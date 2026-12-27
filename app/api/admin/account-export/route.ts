import { env } from "cloudflare:workers";
import { hasPermission } from "../../../auth";
import { apiError, cleanText, readJson } from "../../../api-utils";
import { isAdminTier } from "../../../permissions";
import { requireStaff, writeAudit } from "../../../admin-guard";
import { buildAccountExport } from "../../../account-export";

// One person's copy of their own data, made by staff to answer a privacy request.
//
// A reader's right of access (PIPEDA principle 4.9, Quebec's Law 25 s.27 and its portability
// right, the US state laws) is answered by email: they write from the address on the account, the
// Privacy Officer confirms it is them, and the file made here is what is sent back. There is no
// download in the dashboard, so that a session somebody else is holding is not also a copy of
// everything the account contains.
//
// Making the file is therefore a staff action, and one of the most sensitive in the workspace. It
// takes export_data (which only the developer role and the owner can hold) on top of manage_users,
// a written reason naming the request, and it leaves an audit row for every file. A POST rather
// than a GET, so the reason travels in a body and the same-origin check applies.

export async function POST(request: Request) {
  const guard = await requireStaff(request, { permission: "export_data", write: true, allow: (user) => hasPermission(user, "manage_users") });
  if (guard.response) return guard.response;
  let body: { id?: unknown; reason?: unknown };
  try { body = await readJson<{ id?: unknown; reason?: unknown }>(request, 4_000); } catch { return apiError(400, "INVALID_REQUEST", "The request is invalid."); }
  const id = cleanText(body.id, 140);
  const reason = cleanText(body.reason, 500);
  if (!id) return apiError(422, "USER_REQUIRED", "Choose an account.");
  if (!reason) return apiError(422, "REASON_REQUIRED", "Record the privacy request this copy answers.", { reason: "Required" });
  // Hidden accounts stay with the owner and admin roles here exactly as on the Users tab.
  const target = await env.DB.prepare("SELECT hidden FROM users WHERE id=?").bind(id).first<{ hidden: number }>();
  if (!target || (target.hidden && !isAdminTier(guard.user.role))) return apiError(404, "USER_NOT_FOUND", "That account could not be found.");
  const data = await buildAccountExport(id);
  if (!data) return apiError(404, "USER_NOT_FOUND", "That account could not be found.");
  await writeAudit(guard.user, { action: "privacy_request_export", targetType: "user", targetId: id, reason });
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="radar-account-data-${data.exportedAt.slice(0, 10)}.json"`,
      "cache-control": "private, no-store",
    },
  });
}
