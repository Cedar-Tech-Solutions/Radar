// The operator's published phone number: 1000928808 Ontario Corp., carrying on business as Cedar
// Tech Solutions. Ontario (O. Reg. 17/05 s.32) and Quebec (CPA s.54.4) want a phone number in front
// of anyone buying Pro online, and CASL wants contact details in every commercial email, so it is
// on Terms, Support, the site footer and the marketing email footers. One constant, so a new
// number is a one-line change.
export const SUPPORT_PHONE = {
  display: "+1 613-265-4041",
  tel: "+16132654041",
} as const;

// The one address Radar publishes for everything: questions, corrections, privacy and data
// requests, billing. Pages reach it through <SupportEmail/> (app/templates/SupportEmail.tsx), so a
// new address is a one-line change here and no page can drift to a different one.
export const SUPPORT_EMAIL = "support@cedartechsolutions.ca";
