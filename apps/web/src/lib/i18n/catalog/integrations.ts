/** AP-MEET-02: Administration › Integrations (Google Meet with one organizer account). */
type Status = 'not_configured' | 'disconnected' | 'connected' | 'reconnect_needed';
type AccessType = 'OPEN' | 'TRUSTED' | 'RESTRICTED';
type Result = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'not_configured' | 'forbidden' | 'signed_out';
type EmailStatus = 'not_granted' | 'off' | 'on';
type EmailSenderProvider = 'google' | 'microsoft';
type Platform = 'google_meet' | 'microsoft_teams' | 'zoom' | 'other';
type TeamsLobby = 'everyone' | 'organization' | 'organizer';
type TeamsPresenters = 'organizer' | 'everyone';
type TeamsApplyFailure = 'account_disconnected' | 'reconnect_needed' | 'not_found' | 'unavailable';
type TeamsResult = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'wrong_tenant' | 'not_configured' | 'forbidden' | 'signed_out';

const en = {
  title: 'Integrations',
  intro: 'Outside services AcademiaPath can use for the institution.',
  meet: {
    heading: 'Google Meet',
    intro:
      'AcademiaPath can create a Google Meet for live online teaching sessions with one organizer Google account (the IT training account), and add the meeting recordings to the session after it ends.',
    loading: 'Loading the Google Meet settings…',
    statusLabel: 'Status',
    status: { not_configured: 'Not configured', disconnected: 'Not connected', connected: 'Connected', reconnect_needed: 'Reconnect needed' } as Record<Status, string>,
    notConfigured:
      'This server has no Google OAuth client, so nothing about Google Meet is active and staff paste meeting links by hand as before. The technical lead sets GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and MEET_TOKEN_KEY (setup checklist in infra/README.md).',
    disconnected: 'No Google account is connected. Staff can still paste meeting links by hand.',
    reconnectNeeded:
      'Google no longer accepts the stored authorization (it was revoked, has expired or cannot be read). Connect the account again; until then no meetings are created and no recordings are imported.',
    account: 'Google account',
    connectedAt: 'Connected on',
    autoRecording: 'Automatic recording',
    autoRecordingOn: 'On: a new meeting starts recording when someone allowed to record (for example the organizer account) joins it.',
    autoRecordingOff: 'Off: the account did not allow AcademiaPath to change meeting settings. Connect again and allow it to record new meetings automatically.',
    accessType: 'Who joins without asking',
    accessTypes: {
      OPEN: 'Anyone with the link joins without asking to join.',
      TRUSTED:
        'People in the organizer account’s organization join directly. Students outside it (for example with a personal Gmail account) ask to join, and the host or a co-host admits them.',
      RESTRICTED: 'Only people invited to the meeting join directly. AcademiaPath sends no invitations, so the host must admit every student.',
    } as Record<AccessType, string>,
    accessTypeNote: 'Set on the server (MEET_ACCESS_TYPE); it applies to meetings created from now on.',
    redirectUris: 'Redirect URI to register on the Google OAuth client',
    scopes:
      'AcademiaPath asks only to create meetings, change their settings, see the account’s email address and, optionally, send email from it (notification emails). It never asks to read email or for access to Google Drive.',
    drive:
      'Recordings are saved in the organizer account’s Google Drive. AcademiaPath links to them and changes no sharing: students can open a recording only if that account’s Drive sharing allows it (for example, its “Meet Recordings” folder shared with the university).',
    connect: 'Connect Google account',
    reconnect: 'Connect again',
    connecting: 'Opening Google…',
    disconnect: 'Disconnect',
    disconnectConfirm:
      'Disconnect the Google account? Its authorization is revoked at Google. Meetings already created keep working, but no new ones are created and no recordings are imported.',
    keep: 'Keep it connected',
    disconnectedDone: 'Disconnected. The authorization was revoked at Google.',
    disconnectedNotRevoked:
      'Disconnected here, but Google did not confirm the revocation. Remove AcademiaPath’s access in the Google account’s security settings (third-party connections).',
    results: {
      connected: 'The Google account is connected.',
      denied: 'Access was not granted on Google’s page. Nothing changed.',
      invalid_state: 'This connection attempt is not valid (it was already used or started in another browser session). Start again.',
      expired: 'The connection attempt took longer than 10 minutes. Start again.',
      failed: 'Google did not complete the connection. Nothing changed; try again.',
      scopes_missing: 'The permission to create meetings was not granted, so nothing was connected. Start again and allow it.',
      not_configured: 'Google Meet is not configured on this server.',
      forbidden: 'Only administrators can connect the Google account.',
      signed_out: 'Your session ended before Google sent you back. Sign in and start again.',
    } as Record<Result, string>,
  },
  // AP-MAIL-01: notification emails sent from the connected Google account (AP-MAIL-02: or the Microsoft 365 one).
  email: {
    heading: 'Email notifications',
    intro:
      'AcademiaPath can email notifications from the connected Google or Microsoft 365 account. Each person chooses which ones they receive by email in their notification settings. Emails never include grades, scores, feedback or message text.',
    loading: 'Loading the email settings…',
    statusLabel: 'Status',
    status: { not_granted: 'Not granted', off: 'Off', on: 'On' } as Record<EmailStatus, string>,
    notGranted:
      'No connected account allows AcademiaPath to send email. Connect Google under Google Meet, or Microsoft under Microsoft Teams, and allow sending email; Google Meet and Microsoft Teams work either way.',
    off: 'Email notifications are off: nothing is queued or sent.',
    on: 'Email notifications are on: emails are sent right after the action that causes them.',
    sender: 'Sent from',
    sendFrom: 'Send from',
    sendFromHint: 'Only accounts connected with permission to send email are offered. A change applies at once, also to emails still waiting.',
    providers: { google: 'Google account', microsoft: 'Microsoft 365 account' } as Record<EmailSenderProvider, string>,
    saveSender: 'Save sender',
    senderSaved: (provider: EmailSenderProvider) => `Emails are now sent from the ${provider === 'google' ? 'Google' : 'Microsoft 365'} account.`,
    turnOn: 'Turn on email notifications',
    turnOff: 'Turn off email notifications',
    turnedOn: 'Email notifications are on.',
    turnedOff: 'Email notifications are off. Emails that were waiting were discarded.',
    offNote: 'Turning email off discards the emails still waiting.',
    test: 'Send me a test email',
    testSent: (to: string) => `A test email was sent to ${to}.`,
    waiting: (n: number) => (n === 0 ? 'No emails are waiting.' : n === 1 ? '1 email is waiting to be sent.' : `${n} emails are waiting to be sent.`),
    failed: (n: number) => (n === 1 ? '1 email could not be sent after three tries.' : `${n} emails could not be sent after three tries.`),
    sendWaiting: 'Send waiting emails',
    sendWaitingDone: (sent: number, waiting: number) => `${sent} sent; ${waiting} still waiting.`,
  },
  // AP-MEET-03: the platform new live classes use.
  platform: {
    heading: 'Live class platform',
    intro: 'The platform new live classes use. Classes already created keep the platform they were created with: their links, changes, cancellation and recordings keep working.',
    legend: 'Platform for new live classes',
    options: {
      google_meet: 'Google Meet',
      microsoft_teams: 'Microsoft Teams',
      zoom: 'Zoom (paste the link)',
      other: 'Other (paste the link)',
    } as Record<Platform, string>,
    hints: {
      google_meet: 'A Google Meet is created for each live online class while Google is connected; otherwise staff paste a link.',
      microsoft_teams: 'A Teams meeting is created for each live online class, with its title and times, and follows its changes.',
      zoom: 'Staff paste the Zoom meeting link in each class. Nothing is created automatically.',
      other: 'Staff paste the meeting link in each class. Nothing is created automatically.',
    } as Record<Platform, string>,
    needsConnection: 'Connect it below first.',
    current: 'Current platform',
    save: 'Save platform',
    saved: 'The live class platform was saved.',
    loading: 'Loading the live class platform…',
  },
  // AP-MEET-03: Microsoft Teams through Microsoft Graph (one organizer account).
  teams: {
    heading: 'Microsoft Teams',
    intro:
      'AcademiaPath can create a Microsoft Teams meeting for live online classes with one organizer Microsoft 365 account, keep it in step with the class, and list its recordings for course members.',
    loading: 'Loading the Microsoft Teams settings…',
    statusLabel: 'Status',
    status: { not_configured: 'Not set up', disconnected: 'Not connected', connected: 'Connected', reconnect_needed: 'Reconnect needed' } as Record<Status, string>,
    notConfigured:
      'This server has no Microsoft app registration, so nothing about Teams is active. The technical lead sets MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET and MICROSOFT_TENANT_ID (setup checklist in infra/README.md).',
    disconnected: 'No Microsoft account is connected. Staff can still paste meeting links by hand.',
    reconnectNeeded: 'Microsoft no longer accepts the stored authorization. Connect the account again; until then no Teams meetings are created or changed.',
    account: 'Microsoft account',
    connectedAt: 'Connected on',
    tenant: 'Tenant',
    recordings: 'Recordings',
    recordingsOn: 'Listed for staff after each class; they open with a short-lived link from Microsoft.',
    recordingsOff: 'Not allowed: the account did not grant permission to read meeting recordings. Connect again and allow it.',
    scopes:
      'AcademiaPath asks to sign in (your email), create and change online meetings, read their recordings and read files (to open recordings). You sign in on Microsoft’s page only; AcademiaPath never sees your password.',
    redirectUris: 'Redirect URI to register on the Entra app registration',
    connect: 'Connect Microsoft account',
    reconnect: 'Connect again',
    connecting: 'Opening Microsoft…',
    disconnect: 'Disconnect',
    disconnectConfirm:
      'Disconnect the Microsoft account? Its tokens are deleted here. Meetings already created keep working, but no new ones are created and classes no longer update their meetings. To revoke access at Microsoft too, remove AcademiaPath in the account’s or tenant’s settings.',
    keep: 'Keep it connected',
    disconnectedDone: 'Disconnected. The tokens were deleted.',
    notCurrentPlatform: 'Microsoft Teams is the live class platform but is not connected: new classes get a pasted link until it is connected again.',
    // AP-MEET-06
    check: 'Check connection',
    checking: 'Checking…',
    checkResults: {
      working: 'Working: Microsoft accepts the connection. No meeting was created.',
      reconnect_needed: 'Reconnect needed: Microsoft refused the connection. Connect the account again.',
    } as Record<'working' | 'reconnect_needed', string>,
    options: {
      heading: 'Lobby and presenters',
      intro: 'For new Teams meetings, on this account and on teachers’ own accounts. Classes that already have a meeting keep theirs until you apply the settings.',
      lobby: 'Who skips the lobby',
      lobbyOptions: { everyone: 'Everyone', organization: 'People in the organization', organizer: 'Only the organizer' } as Record<TeamsLobby, string>,
      lobbyHints: {
        everyone: 'Students join directly, also from outside the organization.',
        organization: 'Students whose account is outside the organization wait until someone admits them.',
        organizer: 'Everyone else waits until they are admitted, teachers too.',
      } as Record<TeamsLobby, string>,
      presenters: 'Who can present',
      presenterOptions: { organizer: 'Organizer only', everyone: 'Everyone' } as Record<TeamsPresenters, string>,
      presenterHints: {
        organizer: 'Only the organizer can share a screen. A teacher signed in with another account cannot.',
        everyone: 'Everyone in the meeting can share their screen, students too.',
      } as Record<TeamsPresenters, string>,
      note: 'The organizer is the Microsoft account that created the meeting. The Teams policies of your Microsoft 365 organization can still be stricter.',
      save: 'Save meeting settings',
      saved: 'Saved. New Teams meetings use these settings.',
      apply: 'Apply to upcoming classes',
      applying: 'Applying…',
      applyHint: 'Gives the saved settings to the Teams meetings of classes that have not started. Past classes are not touched.',
      nothing: 'No upcoming class has a Teams meeting.',
      updated: (count: number) => (count === 1 ? '1 class updated.' : `${count} classes updated.`),
      failed: (count: number) => (count === 1 ? '1 class could not be updated:' : `${count} classes could not be updated:`),
      reasons: {
        account_disconnected: 'the account that created its meeting is no longer connected',
        reconnect_needed: 'the account that created its meeting must be connected again',
        not_found: 'the connected account does not have this meeting (deleted in Teams, or created with another account)',
        unavailable: 'Microsoft did not accept the change; try again',
      } as Record<TeamsApplyFailure, string>,
    },
    results: {
      connected: 'The Microsoft account is connected.',
      denied: 'Access was not granted on Microsoft’s page. Nothing changed.',
      invalid_state: 'This connection attempt is not valid (it was already used or started in another browser session). Start again.',
      expired: 'The connection attempt took longer than 10 minutes. Start again.',
      failed: 'Microsoft did not complete the connection. Nothing changed; try again.',
      scopes_missing: 'The permission to create online meetings was not granted, so nothing was connected. Start again and allow it.',
      wrong_tenant: 'That account belongs to another Microsoft 365 organization. Sign in with an account of the institution’s tenant.',
      not_configured: 'Microsoft Teams is not set up on this server.',
      forbidden: 'Only administrators can connect the Microsoft account.',
      signed_out: 'Your session ended before Microsoft sent you back. Sign in and start again.',
    } as Record<TeamsResult, string>,
  },
};

export type IntegrationMessages = typeof en;

const es: IntegrationMessages = {
  title: 'Integraciones',
  intro: 'Servicios externos que AcademiaPath puede usar para la institución.',
  meet: {
    heading: 'Google Meet',
    intro:
      'AcademiaPath puede crear un Google Meet para las sesiones en vivo en línea con una sola cuenta de Google organizadora (la cuenta de capacitación de TI) y agregar las grabaciones a la sesión cuando termina.',
    loading: 'Cargando la configuración de Google Meet…',
    statusLabel: 'Estado',
    status: { not_configured: 'No configurado', disconnected: 'Sin conectar', connected: 'Conectado', reconnect_needed: 'Requiere reconexión' },
    notConfigured:
      'Este servidor no tiene un cliente OAuth de Google, así que nada de Google Meet está activo y el personal pega los enlaces de reunión a mano como antes. El líder técnico configura GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET y MEET_TOKEN_KEY (lista de pasos en infra/README.md).',
    disconnected: 'No hay una cuenta de Google conectada. El personal puede seguir pegando enlaces de reunión a mano.',
    reconnectNeeded:
      'Google ya no acepta la autorización guardada (se revocó, venció o no se puede leer). Vuelve a conectar la cuenta; mientras tanto no se crean reuniones ni se importan grabaciones.',
    account: 'Cuenta de Google',
    connectedAt: 'Conectada el',
    autoRecording: 'Grabación automática',
    autoRecordingOn: 'Activada: una reunión nueva empieza a grabarse cuando entra alguien con permiso para grabar (por ejemplo, la cuenta organizadora).',
    autoRecordingOff: 'Desactivada: la cuenta no permitió que AcademiaPath cambie la configuración de las reuniones. Vuelve a conectarla y permítelo para grabar automáticamente.',
    accessType: 'Quién entra sin pedir permiso',
    accessTypes: {
      OPEN: 'Cualquier persona con el enlace entra sin pedir permiso.',
      TRUSTED:
        'Las personas de la organización de la cuenta organizadora entran directamente. Los estudiantes de fuera (por ejemplo, con una cuenta personal de Gmail) piden entrar y el anfitrión o un coanfitrión los admite.',
      RESTRICTED: 'Solo las personas invitadas a la reunión entran directamente. AcademiaPath no envía invitaciones, así que el anfitrión debe admitir a cada estudiante.',
    },
    accessTypeNote: 'Se configura en el servidor (MEET_ACCESS_TYPE) y se aplica a las reuniones que se creen desde ahora.',
    redirectUris: 'URI de redirección que se registra en el cliente OAuth de Google',
    scopes:
      'AcademiaPath solo pide crear reuniones, cambiar su configuración, ver la dirección de correo de la cuenta y, de forma opcional, enviar correo desde ella (notificaciones por correo). Nunca pide leer el correo ni acceso a Google Drive.',
    drive:
      'Las grabaciones se guardan en el Google Drive de la cuenta organizadora. AcademiaPath enlaza a ellas y no cambia permisos: los estudiantes solo pueden abrir una grabación si el uso compartido de Drive de esa cuenta lo permite (por ejemplo, su carpeta “Meet Recordings” compartida con la universidad).',
    connect: 'Conectar cuenta de Google',
    reconnect: 'Volver a conectar',
    connecting: 'Abriendo Google…',
    disconnect: 'Desconectar',
    disconnectConfirm:
      '¿Desconectar la cuenta de Google? Su autorización se revoca en Google. Las reuniones ya creadas siguen funcionando, pero no se crean nuevas ni se importan grabaciones.',
    keep: 'Mantenerla conectada',
    disconnectedDone: 'Desconectada. La autorización se revocó en Google.',
    disconnectedNotRevoked:
      'Se desconectó aquí, pero Google no confirmó la revocación. Quita el acceso de AcademiaPath en la configuración de seguridad de la cuenta de Google (conexiones de terceros).',
    results: {
      connected: 'La cuenta de Google está conectada.',
      denied: 'No se concedió el acceso en la página de Google. No cambió nada.',
      invalid_state: 'Este intento de conexión no es válido (ya se usó o se inició en otra sesión del navegador). Empieza de nuevo.',
      expired: 'El intento de conexión tardó más de 10 minutos. Empieza de nuevo.',
      failed: 'Google no completó la conexión. No cambió nada; inténtalo de nuevo.',
      scopes_missing: 'No se concedió el permiso para crear reuniones, así que no se conectó nada. Empieza de nuevo y permítelo.',
      not_configured: 'Google Meet no está configurado en este servidor.',
      forbidden: 'Solo los administradores pueden conectar la cuenta de Google.',
      signed_out: 'Tu sesión terminó antes de que Google te devolviera. Inicia sesión y empieza de nuevo.',
    },
  },
  email: {
    heading: 'Notificaciones por correo',
    intro:
      'AcademiaPath puede enviar notificaciones por correo desde la cuenta de Google o de Microsoft 365 conectada. Cada persona elige cuáles recibe por correo en su configuración de notificaciones. Los correos nunca incluyen notas, puntajes, retroalimentación ni el texto de los mensajes.',
    loading: 'Cargando la configuración de correo…',
    statusLabel: 'Estado',
    status: { not_granted: 'Sin permiso', off: 'Desactivadas', on: 'Activadas' },
    notGranted:
      'Ninguna cuenta conectada permite que AcademiaPath envíe correo. Conecta Google en Google Meet, o Microsoft en Microsoft Teams, y permite el envío de correo; Google Meet y Microsoft Teams funcionan en ambos casos.',
    off: 'Las notificaciones por correo están desactivadas: no se encola ni se envía nada.',
    on: 'Las notificaciones por correo están activadas: los correos se envían justo después de la acción que los origina.',
    sender: 'Se envían desde',
    sendFrom: 'Enviar desde',
    sendFromHint: 'Solo se ofrecen las cuentas conectadas con permiso para enviar correo. El cambio se aplica de inmediato, también a los correos en espera.',
    providers: { google: 'Cuenta de Google', microsoft: 'Cuenta de Microsoft 365' },
    saveSender: 'Guardar remitente',
    senderSaved: (provider: EmailSenderProvider) => `Los correos se envían ahora desde la cuenta de ${provider === 'google' ? 'Google' : 'Microsoft 365'}.`,
    turnOn: 'Activar notificaciones por correo',
    turnOff: 'Desactivar notificaciones por correo',
    turnedOn: 'Las notificaciones por correo están activadas.',
    turnedOff: 'Las notificaciones por correo están desactivadas. Se descartaron los correos que estaban en espera.',
    offNote: 'Al desactivar el correo se descartan los correos que aún esperan envío.',
    test: 'Enviarme un correo de prueba',
    testSent: (to: string) => `Se envió un correo de prueba a ${to}.`,
    waiting: (n: number) => (n === 0 ? 'No hay correos en espera.' : n === 1 ? 'Hay 1 correo en espera de envío.' : `Hay ${n} correos en espera de envío.`),
    failed: (n: number) => (n === 1 ? '1 correo no se pudo enviar después de tres intentos.' : `${n} correos no se pudieron enviar después de tres intentos.`),
    sendWaiting: 'Enviar correos en espera',
    sendWaitingDone: (sent: number, waiting: number) => `${sent} enviados; ${waiting} aún en espera.`,
  },
  platform: {
    heading: 'Plataforma de clases en vivo',
    intro: 'La plataforma que usan las nuevas clases en vivo. Las clases ya creadas conservan la plataforma con la que se crearon: sus enlaces, cambios, cancelación y grabaciones siguen funcionando.',
    legend: 'Plataforma para nuevas clases en vivo',
    options: {
      google_meet: 'Google Meet',
      microsoft_teams: 'Microsoft Teams',
      zoom: 'Zoom (pegar el enlace)',
      other: 'Otra (pegar el enlace)',
    },
    hints: {
      google_meet: 'Se crea un Google Meet para cada clase en vivo en línea mientras Google esté conectado; si no, el personal pega un enlace.',
      microsoft_teams: 'Se crea una reunión de Teams para cada clase en vivo en línea, con su título y horario, y sigue sus cambios.',
      zoom: 'El personal pega el enlace de la reunión de Zoom en cada clase. No se crea nada automáticamente.',
      other: 'El personal pega el enlace de la reunión en cada clase. No se crea nada automáticamente.',
    },
    needsConnection: 'Primero conéctala más abajo.',
    current: 'Plataforma actual',
    save: 'Guardar plataforma',
    saved: 'Se guardó la plataforma de clases en vivo.',
    loading: 'Cargando la plataforma de clases en vivo…',
  },
  teams: {
    heading: 'Microsoft Teams',
    intro:
      'AcademiaPath puede crear una reunión de Microsoft Teams para las clases en vivo en línea con una sola cuenta organizadora de Microsoft 365, mantenerla al día con la clase y listar sus grabaciones para los miembros del curso.',
    loading: 'Cargando la configuración de Microsoft Teams…',
    statusLabel: 'Estado',
    status: { not_configured: 'No configurado', disconnected: 'Sin conectar', connected: 'Conectado', reconnect_needed: 'Requiere reconexión' },
    notConfigured:
      'Este servidor no tiene un registro de aplicación de Microsoft, así que nada de Teams está activo. El líder técnico configura MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET y MICROSOFT_TENANT_ID (lista de pasos en infra/README.md).',
    disconnected: 'No hay una cuenta de Microsoft conectada. El personal puede seguir pegando enlaces de reunión a mano.',
    reconnectNeeded: 'Microsoft ya no acepta la autorización guardada. Vuelve a conectar la cuenta; mientras tanto no se crean ni se modifican reuniones de Teams.',
    account: 'Cuenta de Microsoft',
    connectedAt: 'Conectada el',
    tenant: 'Inquilino (tenant)',
    recordings: 'Grabaciones',
    recordingsOn: 'Se listan para el personal después de cada clase; se abren con un enlace temporal de Microsoft.',
    recordingsOff: 'No permitido: la cuenta no concedió permiso para leer las grabaciones de reuniones. Vuelve a conectarla y permítelo.',
    scopes:
      'AcademiaPath pide iniciar sesión (tu correo), crear y modificar reuniones en línea, leer sus grabaciones y leer archivos (para abrir las grabaciones). Inicias sesión solo en la página de Microsoft; AcademiaPath nunca ve tu contraseña.',
    redirectUris: 'URI de redirección que se registra en el registro de aplicación de Entra',
    connect: 'Conectar cuenta de Microsoft',
    reconnect: 'Volver a conectar',
    connecting: 'Abriendo Microsoft…',
    disconnect: 'Desconectar',
    disconnectConfirm:
      '¿Desconectar la cuenta de Microsoft? Sus tokens se eliminan aquí. Las reuniones ya creadas siguen funcionando, pero no se crean nuevas y las clases ya no actualizan sus reuniones. Para revocar también el acceso en Microsoft, quita AcademiaPath en la configuración de la cuenta o del inquilino.',
    keep: 'Mantenerla conectada',
    disconnectedDone: 'Desconectada. Se eliminaron los tokens.',
    notCurrentPlatform: 'Microsoft Teams es la plataforma de clases en vivo pero no está conectado: las nuevas clases reciben un enlace pegado hasta que se vuelva a conectar.',
    check: 'Comprobar conexión',
    checking: 'Comprobando…',
    checkResults: {
      working: 'Funciona: Microsoft acepta la conexión. No se creó ninguna reunión.',
      reconnect_needed: 'Requiere reconexión: Microsoft rechazó la conexión. Vuelve a conectar la cuenta.',
    },
    options: {
      heading: 'Sala de espera y presentadores',
      intro: 'Para las reuniones nuevas de Teams, en esta cuenta y en las cuentas propias de los docentes. Las clases que ya tienen reunión conservan la suya hasta que apliques la configuración.',
      lobby: 'Quién entra sin pasar por la sala de espera',
      lobbyOptions: { everyone: 'Todos', organization: 'Personas de la organización', organizer: 'Solo el organizador' },
      lobbyHints: {
        everyone: 'Los estudiantes entran directamente, también desde fuera de la organización.',
        organization: 'Los estudiantes con una cuenta de fuera de la organización esperan hasta que alguien los admita.',
        organizer: 'Todos los demás esperan hasta que los admitan, también los docentes.',
      },
      presenters: 'Quién puede presentar',
      presenterOptions: { organizer: 'Solo el organizador', everyone: 'Todos' },
      presenterHints: {
        organizer: 'Solo el organizador puede compartir pantalla. Un docente que entra con otra cuenta no puede.',
        everyone: 'Todos en la reunión pueden compartir su pantalla, también los estudiantes.',
      },
      note: 'El organizador es la cuenta de Microsoft que creó la reunión. Las políticas de Teams de tu organización de Microsoft 365 pueden ser más estrictas.',
      save: 'Guardar configuración de reuniones',
      saved: 'Guardado. Las reuniones nuevas de Teams usan esta configuración.',
      apply: 'Aplicar a las próximas clases',
      applying: 'Aplicando…',
      applyHint: 'Da la configuración guardada a las reuniones de Teams de las clases que aún no empiezan. Las clases pasadas no se tocan.',
      nothing: 'Ninguna clase próxima tiene una reunión de Teams.',
      updated: (count) => (count === 1 ? '1 clase actualizada.' : `${count} clases actualizadas.`),
      failed: (count) => (count === 1 ? 'No se pudo actualizar 1 clase:' : `No se pudieron actualizar ${count} clases:`),
      reasons: {
        account_disconnected: 'la cuenta que creó su reunión ya no está conectada',
        reconnect_needed: 'hay que volver a conectar la cuenta que creó su reunión',
        not_found: 'la cuenta conectada no tiene esta reunión (se eliminó en Teams o se creó con otra cuenta)',
        unavailable: 'Microsoft no aceptó el cambio; inténtalo de nuevo',
      },
    },
    results: {
      connected: 'La cuenta de Microsoft está conectada.',
      denied: 'No se concedió el acceso en la página de Microsoft. No cambió nada.',
      invalid_state: 'Este intento de conexión no es válido (ya se usó o se inició en otra sesión del navegador). Empieza de nuevo.',
      expired: 'El intento de conexión tardó más de 10 minutos. Empieza de nuevo.',
      failed: 'Microsoft no completó la conexión. No cambió nada; inténtalo de nuevo.',
      scopes_missing: 'No se concedió el permiso para crear reuniones en línea, así que no se conectó nada. Empieza de nuevo y permítelo.',
      wrong_tenant: 'Esa cuenta pertenece a otra organización de Microsoft 365. Inicia sesión con una cuenta del inquilino de la institución.',
      not_configured: 'Microsoft Teams no está configurado en este servidor.',
      forbidden: 'Solo los administradores pueden conectar la cuenta de Microsoft.',
      signed_out: 'Tu sesión terminó antes de que Microsoft te devolviera. Inicia sesión y empieza de nuevo.',
    },
  },
};

export const integrations = { en, es };
