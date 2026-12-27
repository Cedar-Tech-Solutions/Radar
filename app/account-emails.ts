// The notice sent when an account is scheduled for deletion, in the reader's own language.
//
// It exists for two readers. The one who asked gets the date in writing, and what is and is not
// kept. The one who did not ask - a session left open on a shared computer, a wrong tap - gets the
// only warning there is, while the fourteen days in which it can be put right are still running.
//
// Transactional: it is about the account itself, so it goes out whatever the reader's marketing
// preferences are and carries no List-Unsubscribe header. Pure, like app/billing-emails.ts whose
// frame it borrows, so the tests can render it in every language.

import { type EmailLocale, formatDate, render } from "./billing-emails";

const SUPPORT_EMAIL = "support@cedartechsolutions.ca";

interface Copy {
  kicker: string;
  subject: string;
  title: string;
  greeting: (name: string | null) => string;
  closed: string;
  kept: (days: number, date: string) => string;
  restore: (date: string) => string;
  appStore: string;
  dateLabel: string;
  button: string;
  mailSubject: string;
  footer: string;
}

const COPY: Record<EmailLocale, Copy> = {
  en: {
    kicker: "Your account",
    subject: "Your Radar account is scheduled for deletion",
    title: "Your account is closed",
    greeting: (name) => (name ? `Hi ${name},` : "Hi,"),
    closed: "You asked us to delete your Radar account. It is closed now: you are signed out, alerts have stopped, and a Radar Pro subscription bought on the web is canceled.",
    kept: (days, date) => `We keep the account's information for ${days} days and then delete it permanently, on ${date}. Nobody can sign in to it in the meantime.`,
    restore: (date) => `Changed your mind, or did not ask for this? Reply to this email or write to ${SUPPORT_EMAIL} before ${date} and we will reopen the account.`,
    appStore: "A subscription bought through the App Store is not canceled by deleting your account. Cancel it in Settings, under your name, then Subscriptions.",
    dateLabel: "Permanently deleted on",
    button: "Keep my account",
    mailSubject: "Keep my Radar account",
    footer: "This notice is about your Radar account itself, so it is sent regardless of your email preferences.",
  },
  fr: {
    kicker: "Votre compte",
    subject: "La suppression de votre compte Radar est planifiée",
    title: "Votre compte est fermé",
    greeting: (name) => (name ? `Bonjour ${name},` : "Bonjour,"),
    closed: "Vous nous avez demandé de supprimer votre compte Radar. Il est maintenant fermé : vous êtes déconnecté, les alertes sont arrêtées et tout abonnement Radar Pro acheté sur le Web est annulé.",
    kept: (days, date) => `Nous conservons les renseignements du compte pendant ${days} jours, puis nous les supprimons définitivement, le ${date}. Personne ne peut s'y connecter entre-temps.`,
    restore: (date) => `Vous avez changé d'avis, ou vous n'avez pas fait cette demande? Répondez à ce courriel ou écrivez à ${SUPPORT_EMAIL} avant le ${date} et nous rouvrirons le compte.`,
    appStore: "Un abonnement acheté dans l'App Store n'est pas annulé par la suppression de votre compte. Annulez-le dans Réglages, sous votre nom, puis Abonnements.",
    dateLabel: "Suppression définitive le",
    button: "Conserver mon compte",
    mailSubject: "Conserver mon compte Radar",
    footer: "Cet avis concerne votre compte Radar lui-même. Il vous est envoyé quelles que soient vos préférences de courriel.",
  },
  es: {
    kicker: "Tu cuenta",
    subject: "Tu cuenta de Radar está programada para eliminarse",
    title: "Tu cuenta está cerrada",
    greeting: (name) => (name ? `Hola, ${name}:` : "Hola:"),
    closed: "Nos pediste eliminar tu cuenta de Radar. Ya está cerrada: tu sesión se cerró, las alertas se detuvieron y cualquier suscripción a Radar Pro comprada en la web quedó cancelada.",
    kept: (days, date) => `Conservamos la información de la cuenta durante ${days} días y después la eliminamos de forma permanente, el ${date}. Mientras tanto, nadie puede iniciar sesión en ella.`,
    restore: (date) => `¿Cambiaste de opinión o no pediste esto? Responde a este correo o escribe a ${SUPPORT_EMAIL} antes del ${date} y volveremos a abrir la cuenta.`,
    appStore: "Una suscripción comprada en el App Store no se cancela al eliminar tu cuenta. Cancélala en Ajustes, bajo tu nombre, en Suscripciones.",
    dateLabel: "Eliminación permanente el",
    button: "Conservar mi cuenta",
    mailSubject: "Conservar mi cuenta de Radar",
    footer: "Este aviso trata sobre tu cuenta de Radar, por eso se envía independientemente de tus preferencias de correo.",
  },
};

export function buildDeletionScheduledEmail(input: { locale: EmailLocale; recipientName: string | null; timezone: string | null; purgeAt: Date; graceDays: number }) {
  const copy = COPY[input.locale];
  const date = formatDate(Math.floor(input.purgeAt.getTime() / 1000), input.locale, input.timezone);
  return render({
    locale: input.locale,
    kicker: copy.kicker,
    subject: copy.subject,
    title: copy.title,
    greeting: copy.greeting(input.recipientName),
    paragraphs: [copy.closed, copy.kept(input.graceDays, date), copy.restore(date), copy.appStore],
    facts: [[copy.dateLabel, date]],
    button: { label: copy.button, url: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(copy.mailSubject)}` },
    footer: [copy.footer],
  });
}
