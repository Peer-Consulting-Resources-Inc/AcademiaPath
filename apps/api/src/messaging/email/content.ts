/**
 * AP-MAIL-01: the text of a notification email in the recipient's language. Each email says only what happened and
 * where (course, a title every recipient may see), links to the page the in-app notification opens and to the
 * notification settings. Never a message or post body, a grade, a score or feedback: a released grade is only "A grade
 * was released in {course}". Plain text plus a simple HTML version (escaped; no images, no tracking).
 */
import type { NotificationType } from '../notify.js';
import { escapeHtml } from './mime.js';

export type EmailLocale = 'es' | 'en';
export type EmailContent = { subject: string; text: string; html: string };
export type EmailCourse = { code: string; title: string } | null;

/** The only notification fields an email may use (copied into the outbox; everything else is dropped). */
export const EMAIL_DATA_KEYS = ['senderName', 'title', 'topicTitle', 'recordingTitle', 'change', 'startsAt'] as const;

const MAX_FIELD = 160;
const field = (data: Record<string, string>, key: string) => (data[key] ?? '').slice(0, MAX_FIELD);
const courseLabel = (course: EmailCourse) => (course ? `${course.code} ${course.title}`.slice(0, MAX_FIELD) : '');

type Sentence = { subject: string; line: string };
type Texts = {
  open: string;
  footer: string;
  settings: string;
  automatic: string;
  when: (startsAt: string) => string;
  sentence: (type: NotificationType, data: Record<string, string>, course: string) => Sentence;
  test: Sentence;
};

function formatWhen(startsAt: string, locale: EmailLocale, timeZone: string): string {
  const date = new Date(startsAt);
  if (!startsAt || Number.isNaN(date.getTime())) return '';
  return `${new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short', timeZone }).format(date)} (${timeZone})`;
}

const EN: Omit<Texts, 'when'> = {
  open: 'Open in AcademiaPath',
  footer: 'You receive this email because of your notification settings in AcademiaPath.',
  settings: 'Change your notification settings',
  automatic: 'This is an automatic message; replies are not read.',
  test: { subject: 'AcademiaPath test email', line: 'This test email confirms that AcademiaPath can send notification emails from the connected Google account.' },
  sentence: (type, data, course) => {
    const inCourse = course ? ` in ${course}` : '';
    switch (type) {
      case 'direct_message':
        return { subject: `New message from ${field(data, 'senderName')}`, line: `${field(data, 'senderName')} sent you a message${inCourse}.` };
      case 'course_message':
        return { subject: `New message${inCourse}`, line: `There is a new message in the course conversation${inCourse}.` };
      case 'announcement':
        return { subject: `New announcement: ${field(data, 'title')}`, line: `A new announcement was published${inCourse}: ${field(data, 'title')}.` };
      case 'grade_released':
        return { subject: `A grade was released${inCourse}`, line: `A grade was released${inCourse}.` };
      case 'certificate_issued':
        return { subject: 'A certificate was issued to you', line: `A certificate was issued to you${course ? ` for ${course}` : ''}.` };
      case 'forum_reply':
        return { subject: `New reply in the forum${inCourse}`, line: `Someone replied in the forum topic "${field(data, 'topicTitle')}"${inCourse}.` };
      case 'forum_topic':
        return { subject: `New forum topic${inCourse}`, line: `A new forum topic was started${inCourse}: ${field(data, 'topicTitle')}.` };
      case 'recording_available':
        return { subject: `A class recording is available${inCourse}`, line: `A class recording is available${inCourse}: ${field(data, 'recordingTitle')}.` };
      case 'live_class': {
        const verb = data.change === 'cancelled' ? 'cancelled' : data.change === 'changed' ? 'changed' : 'scheduled';
        return { subject: `Live class ${verb}${inCourse}: ${field(data, 'title')}`, line: `A live class was ${verb}${inCourse}: ${field(data, 'title')}.` };
      }
      case 'course_added':
        return { subject: `You were added to ${course || 'a course'}`, line: `You were added to ${course || 'a course'}.` };
      case 'deadline_reminder':
        return { subject: `A deadline is coming up${inCourse}`, line: `A deadline is coming up${inCourse}.` };
    }
  },
};

const ES: Omit<Texts, 'when'> = {
  open: 'Abrir en AcademiaPath',
  footer: 'Recibes este correo por tu configuración de notificaciones en AcademiaPath.',
  settings: 'Cambiar la configuración de notificaciones',
  automatic: 'Este es un mensaje automático; las respuestas no se leen.',
  test: { subject: 'Correo de prueba de AcademiaPath', line: 'Este correo de prueba confirma que AcademiaPath puede enviar notificaciones por correo desde la cuenta de Google conectada.' },
  sentence: (type, data, course) => {
    const inCourse = course ? ` en ${course}` : '';
    switch (type) {
      case 'direct_message':
        return { subject: `Nuevo mensaje de ${field(data, 'senderName')}`, line: `${field(data, 'senderName')} te envió un mensaje${inCourse}.` };
      case 'course_message':
        return { subject: `Nuevo mensaje${inCourse}`, line: `Hay un nuevo mensaje en la conversación del curso${inCourse}.` };
      case 'announcement':
        return { subject: `Nuevo anuncio: ${field(data, 'title')}`, line: `Se publicó un nuevo anuncio${inCourse}: ${field(data, 'title')}.` };
      case 'grade_released':
        return { subject: `Se publicó una calificación${inCourse}`, line: `Se publicó una calificación${inCourse}.` };
      case 'certificate_issued':
        return { subject: 'Se emitió un certificado a tu nombre', line: `Se emitió un certificado a tu nombre${course ? ` por ${course}` : ''}.` };
      case 'forum_reply':
        return { subject: `Nueva respuesta en el foro${inCourse}`, line: `Alguien respondió en el tema del foro "${field(data, 'topicTitle')}"${inCourse}.` };
      case 'forum_topic':
        return { subject: `Nuevo tema en el foro${inCourse}`, line: `Se inició un nuevo tema en el foro${inCourse}: ${field(data, 'topicTitle')}.` };
      case 'recording_available':
        return { subject: `Hay una grabación de clase disponible${inCourse}`, line: `Hay una grabación de clase disponible${inCourse}: ${field(data, 'recordingTitle')}.` };
      case 'live_class': {
        const verb = data.change === 'cancelled' ? 'cancelada' : data.change === 'changed' ? 'modificada' : 'programada';
        return { subject: `Clase en vivo ${verb}${inCourse}: ${field(data, 'title')}`, line: `Clase en vivo ${verb}${inCourse}: ${field(data, 'title')}.` };
      }
      case 'course_added':
        return { subject: `Te agregaron a ${course || 'un curso'}`, line: `Te agregaron a ${course || 'un curso'}.` };
      case 'deadline_reminder':
        return { subject: `Se acerca una fecha límite${inCourse}`, line: `Se acerca una fecha límite${inCourse}.` };
    }
  },
};

const WHEN = { en: (value: string) => `Starts: ${value}.`, es: (value: string) => `Inicio: ${value}.` };

function compose(locale: EmailLocale, sentence: Sentence, extra: string[], link: string, settingsLink: string): EmailContent {
  const t = locale === 'en' ? EN : ES;
  const lines = [sentence.line, ...extra];
  const text = [...lines, '', `${t.open}: ${link}`, '', '--', t.footer, `${t.settings}: ${settingsLink}`, t.automatic, ''].join('\n');
  const html = [
    '<!doctype html>',
    `<html lang="${locale}"><head><meta charset="utf-8"><title>${escapeHtml(sentence.subject)}</title></head>`,
    '<body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">',
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p><a href="${escapeHtml(link)}">${escapeHtml(t.open)}</a></p>`,
    '<hr style="border:none;border-top:1px solid #d1d5db">',
    `<p style="font-size:12px;color:#4b5563">${escapeHtml(t.footer)} <a href="${escapeHtml(settingsLink)}">${escapeHtml(t.settings)}</a>. ${escapeHtml(t.automatic)}</p>`,
    '</body></html>',
  ].join('\n');
  return { subject: sentence.subject, text, html };
}

/** The email for one notification. `link` and `settingsLink` are absolute web addresses. */
export function renderNotificationEmail(input: {
  type: NotificationType;
  locale: EmailLocale;
  data: Record<string, string>;
  course: EmailCourse;
  link: string;
  settingsLink: string;
  timeZone: string;
}): EmailContent {
  const t = input.locale === 'en' ? EN : ES;
  const sentence = t.sentence(input.type, input.data, courseLabel(input.course));
  const extra: string[] = [];
  if (input.type === 'live_class' && input.data.change !== 'cancelled') {
    const when = formatWhen(input.data.startsAt ?? '', input.locale, input.timeZone);
    if (when) extra.push(WHEN[input.locale](when));
  }
  return compose(input.locale, sentence, extra, input.link, input.settingsLink);
}

/** The administrator's test email. */
export function renderTestEmail(locale: EmailLocale, link: string, settingsLink: string): EmailContent {
  return compose(locale, (locale === 'en' ? EN : ES).test, [], link, settingsLink);
}
