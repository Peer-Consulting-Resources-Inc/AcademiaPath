/** AP-MEET-04: "My meeting account" (a person's own Google or Microsoft account for live classes) and its list for administrators. */
type Platform = 'google_meet' | 'microsoft_teams';
type Status = 'connected' | 'reconnect_needed';
type Result = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'wrong_tenant' | 'other_account' | 'not_configured' | 'forbidden' | 'signed_out';
const PROVIDER: Record<Platform, string> = { google_meet: 'Google', microsoft_teams: 'Microsoft' };

const en = {
  title: 'My meeting account',
  intro:
    'One account can host only one meeting at a time. Connect your own and the classes you create are hosted on it; without one, they use the institution’s shared account.',
  loading: 'Loading your meeting account…',
  forbidden: 'Only people who can schedule classes use a meeting account of their own.',
  noAccountPlatform: 'Live classes currently use a pasted meeting link, so there is no account to connect.',
  notConfigured: (platform: Platform) => `You cannot connect an account now: ${PROVIDER[platform]} is not set up on this server, or you no longer schedule classes.`,
  heading: { google_meet: 'My account for Google Meet', microsoft_teams: 'My account for Microsoft Teams' } as Record<Platform, string>,
  statusLabel: 'Status',
  notConnected: 'Not connected',
  status: { connected: 'Connected', reconnect_needed: 'Reconnect needed' } as Record<Status, string>,
  none: 'You have no account of your own connected: your classes are created on the institution’s shared account.',
  tenantOnly: 'Use your Microsoft account of the institution; accounts of other organizations are refused.',
  permissions:
    'AcademiaPath asks only to create and manage meetings, find their recordings and see the account’s email address. It cannot read or send your email; notification emails keep using the institution’s account.',
  reconnectNeeded: (platform: Platform) =>
    `${PROVIDER[platform]} no longer accepts the stored authorization. Connect the same account again; until then its classes are not updated and new classes use the shared account.`,
  otherPlatform: 'This platform is not the current one. The account still hosts the classes created on it.',
  account: 'Account',
  connectedAt: 'Connected on',
  recordings: 'Recordings',
  recordingsOn: 'Added to each class automatically.',
  recordingsOff: 'This account did not allow reading recordings; add their links by hand.',
  upcoming: 'Upcoming classes on this account',
  connect: { google_meet: 'Connect my Google account', microsoft_teams: 'Connect my Microsoft account' } as Record<Platform, string>,
  reconnect: 'Connect again',
  connecting: 'Opening the sign-in page…',
  disconnect: 'Disconnect',
  confirm: 'Disconnect this account?',
  effect:
    'Classes it hosts keep their join links, but AcademiaPath stops updating or cancelling those meetings and adding their recordings, even if the account is connected again later. New classes use the shared account.',
  affected: (n: number) => (n === 0 ? 'No upcoming class is affected.' : n === 1 ? '1 upcoming class is affected:' : `${n} upcoming classes are affected:`),
  more: (n: number) => `and ${n} more`,
  keep: 'Keep it connected',
  disconnected: (n: number) => (n === 0 ? 'The account was disconnected.' : n === 1 ? 'The account was disconnected. 1 upcoming class keeps only its link.' : `The account was disconnected. ${n} upcoming classes keep only their link.`),
  results: {
    connected: () => 'Your account is connected. The classes you create from now on are hosted on it.',
    denied: (platform: Platform) => `Access was not granted on ${PROVIDER[platform]}’s page. Nothing changed.`,
    invalid_state: () => 'This connection attempt is not valid (it was already used or started in another session). Start again.',
    expired: () => 'The connection attempt took longer than 10 minutes. Start again.',
    failed: (platform: Platform) => `${PROVIDER[platform]} did not complete the connection. Nothing changed; try again.`,
    scopes_missing: () => 'The permission to create meetings was not granted, so nothing was connected. Start again and allow it.',
    wrong_tenant: () => 'That Microsoft account belongs to another organization. Use your account of the institution.',
    other_account: () => 'Another account of yours is already connected. Disconnect it first to use a different one.',
    not_configured: (platform: Platform) => `${PROVIDER[platform]} is not set up on this server.`,
    forbidden: () => 'Only people who can schedule classes can connect an account of their own.',
    signed_out: () => 'Your session ended before you were sent back. Sign in and start again.',
  } as Record<Result, (platform: Platform) => string>,
  // The class form and the recordings panel.
  form: {
    overlap: 'This account already hosts a class at that time.',
    overlapHint: 'You can still save it, but one account can host only one meeting at a time.',
    hostedOn: {
      own: 'Hosted on your own account.',
      shared: 'Hosted on the institution’s shared account.',
      other: 'Hosted on another teacher’s account.',
    } as Record<'own' | 'shared' | 'other', string>,
    linkOnly:
      'The account that hosted this class was disconnected. The join link still works, but the meeting no longer follows changes made here and recordings are not added automatically: paste their links instead.',
  },
  // Administration › Integrations.
  admin: {
    heading: 'Personal meeting accounts',
    intro: 'Accounts that people connected to host their own classes. Revoking one works like its owner disconnecting it.',
    loading: 'Loading the personal meeting accounts…',
    empty: 'Nobody has connected an account of their own.',
    person: 'Person',
    platform: 'Platform',
    account: 'Account',
    connectedAt: 'Connected on',
    action: 'Action',
    platforms: { google_meet: 'Google Meet', microsoft_teams: 'Microsoft Teams' } as Record<Platform, string>,
    revoke: 'Revoke',
    revokeFor: (name: string) => `Revoke the meeting account of ${name}`,
    confirm: (name: string, email: string) => `Revoke ${email}, the meeting account of ${name}?`,
    keep: 'Keep it',
    revoked: (n: number) => (n === 0 ? 'The account was revoked.' : n === 1 ? 'The account was revoked. 1 upcoming class keeps only its link.' : `The account was revoked. ${n} upcoming classes keep only their link.`),
  },
};

const es: typeof en = {
  title: 'Mi cuenta de reuniones',
  intro:
    'Una cuenta solo puede alojar una reunión a la vez. Conecta la tuya y las clases que crees se alojarán en ella; sin una propia, usan la cuenta compartida de la institución.',
  loading: 'Cargando tu cuenta de reuniones…',
  forbidden: 'Solo quienes pueden programar clases usan una cuenta de reuniones propia.',
  noAccountPlatform: 'Las clases en vivo usan ahora un enlace de reunión pegado, así que no hay ninguna cuenta que conectar.',
  notConfigured: (platform) => `Ahora no puedes conectar una cuenta: ${PROVIDER[platform]} no está configurado en este servidor o ya no programas clases.`,
  heading: { google_meet: 'Mi cuenta para Google Meet', microsoft_teams: 'Mi cuenta para Microsoft Teams' },
  statusLabel: 'Estado',
  notConnected: 'Sin conectar',
  status: { connected: 'Conectada', reconnect_needed: 'Hay que volver a conectarla' },
  none: 'No tienes ninguna cuenta propia conectada: tus clases se crean en la cuenta compartida de la institución.',
  tenantOnly: 'Usa tu cuenta de Microsoft de la institución; las de otras organizaciones se rechazan.',
  permissions:
    'AcademiaPath solo pide permiso para crear y gestionar reuniones, encontrar sus grabaciones y ver el correo de la cuenta. No puede leer ni enviar tu correo; los avisos por correo siguen saliendo de la cuenta de la institución.',
  reconnectNeeded: (platform) =>
    `${PROVIDER[platform]} ya no acepta la autorización guardada. Vuelve a conectar la misma cuenta; mientras tanto, sus clases no se actualizan y las clases nuevas usan la cuenta compartida.`,
  otherPlatform: 'Esta plataforma no es la actual. La cuenta sigue alojando las clases creadas en ella.',
  account: 'Cuenta',
  connectedAt: 'Conectada el',
  recordings: 'Grabaciones',
  recordingsOn: 'Se agregan automáticamente a cada clase.',
  recordingsOff: 'Esta cuenta no permitió leer las grabaciones; agrega sus enlaces a mano.',
  upcoming: 'Próximas clases en esta cuenta',
  connect: { google_meet: 'Conectar mi cuenta de Google', microsoft_teams: 'Conectar mi cuenta de Microsoft' },
  reconnect: 'Volver a conectar',
  connecting: 'Abriendo la página de inicio de sesión…',
  disconnect: 'Desconectar',
  confirm: '¿Desconectar esta cuenta?',
  effect:
    'Las clases que aloja conservan su enlace, pero AcademiaPath deja de actualizar o cancelar esas reuniones y de agregar sus grabaciones, aunque la cuenta se vuelva a conectar más adelante. Las clases nuevas usan la cuenta compartida.',
  affected: (n) => (n === 0 ? 'No afecta a ninguna clase próxima.' : n === 1 ? 'Afecta a 1 clase próxima:' : `Afecta a ${n} clases próximas:`),
  more: (n) => `y ${n} más`,
  keep: 'Mantenerla conectada',
  disconnected: (n) => (n === 0 ? 'La cuenta se desconectó.' : n === 1 ? 'La cuenta se desconectó. 1 clase próxima conserva solo su enlace.' : `La cuenta se desconectó. ${n} clases próximas conservan solo su enlace.`),
  results: {
    connected: () => 'Tu cuenta está conectada. Las clases que crees desde ahora se alojarán en ella.',
    denied: (platform) => `No se concedió el acceso en la página de ${PROVIDER[platform]}. No cambió nada.`,
    invalid_state: () => 'Este intento de conexión no es válido (ya se usó o se inició en otra sesión). Empieza de nuevo.',
    expired: () => 'El intento de conexión tardó más de 10 minutos. Empieza de nuevo.',
    failed: (platform) => `${PROVIDER[platform]} no completó la conexión. No cambió nada; inténtalo de nuevo.`,
    scopes_missing: () => 'No se concedió el permiso para crear reuniones, así que no se conectó nada. Empieza de nuevo y permítelo.',
    wrong_tenant: () => 'Esa cuenta de Microsoft es de otra organización. Usa tu cuenta de la institución.',
    other_account: () => 'Ya tienes otra cuenta conectada. Desconéctala primero para usar una distinta.',
    not_configured: (platform) => `${PROVIDER[platform]} no está configurado en este servidor.`,
    forbidden: () => 'Solo quienes pueden programar clases pueden conectar una cuenta propia.',
    signed_out: () => 'Tu sesión terminó antes de que volvieras. Inicia sesión y empieza de nuevo.',
  },
  form: {
    overlap: 'Esta cuenta ya aloja una clase a esa hora.',
    overlapHint: 'Puedes guardarla igualmente, pero una cuenta solo puede alojar una reunión a la vez.',
    hostedOn: {
      own: 'Se aloja en tu propia cuenta.',
      shared: 'Se aloja en la cuenta compartida de la institución.',
      other: 'Se aloja en la cuenta de otro docente.',
    },
    linkOnly:
      'La cuenta que alojaba esta clase se desconectó. El enlace sigue funcionando, pero la reunión ya no sigue los cambios hechos aquí y las grabaciones no se agregan automáticamente: pega sus enlaces.',
  },
  admin: {
    heading: 'Cuentas de reuniones personales',
    intro: 'Cuentas que cada persona conectó para alojar sus propias clases. Revocar una equivale a que su dueño la desconecte.',
    loading: 'Cargando las cuentas de reuniones personales…',
    empty: 'Nadie ha conectado una cuenta propia.',
    person: 'Persona',
    platform: 'Plataforma',
    account: 'Cuenta',
    connectedAt: 'Conectada el',
    action: 'Acción',
    platforms: { google_meet: 'Google Meet', microsoft_teams: 'Microsoft Teams' },
    revoke: 'Revocar',
    revokeFor: (name) => `Revocar la cuenta de reuniones de ${name}`,
    confirm: (name, email) => `¿Revocar ${email}, la cuenta de reuniones de ${name}?`,
    keep: 'Mantenerla',
    revoked: (n) => (n === 0 ? 'La cuenta se revocó.' : n === 1 ? 'La cuenta se revocó. 1 clase próxima conserva solo su enlace.' : `La cuenta se revocó. ${n} clases próximas conservan solo su enlace.`),
  },
};

export const meetingAccount = { en, es };
