import { readFile, rename, writeFile } from 'node:fs/promises';
import { ProtocolError } from './transport.mjs';

/* Interface language of the main process (tray menu, notifications, native dialogs, the dashboard's summary), the
   same as the page's (renderer/i18n.js). Kept between sessions in a small JSON file of the data folder; without a
   choice of the user (no file, or an unreadable one), the system locale decides: French when it is French, English
   otherwise. A missing text falls back to English. */
export const LANGUAGES = Object.freeze(['en', 'fr']);

export function validLanguage(value) {
  if (!LANGUAGES.includes(value)) throw new ProtocolError('INVALID_PARAMETER');
  return value;
}
// The language for a system locale ("fr-FR", "fr", "en-US"…).
export const languageOf = systemLocale => (/^fr\b/i.test(String(systemLocale ?? '')) ? 'fr' : 'en');

export class LanguageFile {
  constructor({ file }) { this.file = file; }
  // The stored choice, or null when there is none.
  async load() {
    try {
      const { language } = JSON.parse(await readFile(this.file, 'utf8'));
      return LANGUAGES.includes(language) ? language : null;
    } catch { return null; }
  }
  async save(language) {
    validLanguage(language);
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify({ language }), { mode: 0o600 });
    await rename(temporary, this.file);
    return language;
  }
}

// Locale for dates and numbers: 24-hour clock in both languages.
export const localeOf = language => (language === 'fr' ? 'fr-FR' : 'en-GB');

// Plural endings: in French, 0 and 1 are singular; in English, only 1.
const fs = n => (n > 1 ? 's' : ''), es = n => (n === 1 ? '' : 's');
const TEXT = {
  fr: {
    'notice.outage.title': 'Internet coupé',
    'notice.outage.body': 'Tado° Manager pilote le chauffage en local avec les programmes copiés.',
    'notice.online.title': 'Internet revenu',
    'notice.online.body': 'Le cloud tado° reprend la main. Ouvrez Tado° Manager pour réconcilier les changements faits hors ligne.',
    'notice.onlineLogin.body': 'Le cloud tado° reprend la main. Reconnectez-vous dans Tado° Manager pour réconcilier.',
    'about.title': 'À propos de {name}',
    'about.detail': 'Pilotage du chauffage tado°.\nCrédit : {credit}',
    'button.close': 'Fermer',
    'button.cancel': 'Annuler',
    'button.continue': 'Continuer',
    'button.confirm': 'Confirmer',
    'button.pair': 'Appairer',
    'button.forget': 'Oublier',
    'button.enable': 'Activer',
    'tray.outageOn': 'Internet coupé · pilotage local actif',
    'tray.outageOff': 'Internet coupé · pilotage local à l’arrêt',
    'tray.localOn': 'Mode local · pilotage automatique actif',
    'tray.localOff': 'Mode local · pilotage manuel',
    'tray.cloud': 'Mode cloud tado°',
    'tray.idle': 'Non connecté · surveillance de la connexion',
    'tray.open': 'Ouvrir Tado° Manager',
    'tray.dashboard': 'Dashboard',
    'tray.about': 'À propos',
    'tray.quit': 'Quitter Tado° Manager',
    'login.title': 'Connexion tado°',
    'where.home': 'Maison : {home}',
    'where.room': ' · pièce : {room}',
    'room.name': 'Pièce {id}',
    'home.name': 'Maison {id}',
    'homeAction.away': 'Passer la maison en mode absent ?',
    'homeAction.away.detail': 'Toutes les pièces suivent leur réglage « absent » jusqu’à votre retour (bouton « Retour à la maison »).',
    'homeAction.home': 'Repasser la maison en mode présent ?',
    'homeAction.home.detail': 'Les pièces reprennent leurs consignes de présence.',
    'homeAction.off': 'Éteindre le chauffage de toutes les pièces ?',
    'homeAction.off.detail': 'Jusqu’à la prochaine commande : le programme ne reprend que par « Programme ».',
    'homeAction.resume': 'Remettre toutes les pièces sur leur programme ?',
    'homeAction.resume.detail': 'Les commandes manuelles et les maintiens entre deux seuils s’arrêtent dans toutes les pièces. Chacune reprend son créneau Tado° Manager s’il y en a un en cours, sinon le programme tado°.',
    'homeAction.boost': 'Boost : toutes les pièces à leur maximum pendant 30 minutes ?',
    'homeAction.boost.detail': 'Ensuite, chaque pièce reprend son programme.',
    'homeAction.title': 'Commande sur toute la maison',
    'quota.title': 'Quota tado° presque atteint',
    'quota.message': p => `Cette lecture coûte ${p.atLeast ? 'au moins ' : ''}${p.requests} requête${fs(p.requests)} `
      + `et entame la réserve de ${p.reserve} gardée pour les commandes de chauffage.`,
    'quota.detail': p => `Il reste ${p.remaining} requête${fs(p.remaining)} aujourd’hui sur ce compte tado° (tous appareils et applications confondus).`,
    'pair.title': 'Appairer le bridge tado° avec Tado° Manager',
    'pair.message': 'Tado° Manager deviendra le seul contrôleur HomeKit de ce bridge.',
    'pair.detail': 'Apple Maison, Home Assistant (HomeKit) ou tout autre contrôleur HomeKit déjà appairé doit en être retiré '
      + 'avant, sinon le bridge refusera. Ensuite, eux ne pourront plus le piloter en local. '
      + 'Le code d’appairage figure sur l’étiquette du bridge (format 123-45-678).',
    'forget.title': 'Oublier le bridge',
    'forget.message': 'Supprimer l’appairage HomeKit de Tado° Manager ?',
    'forget.detail': 'Tado° Manager tente d’abord de se retirer du bridge, ce qui le libère pour un autre contrôleur. '
      + 'Si le bridge est injoignable, il restera réservé : il faudra alors le réinitialiser (bouton maintenu plus de 10 s).',
    'command.title': 'Commande sur un appareil réel',
    'command.resume': 'Reprendre le programme automatique ?',
    'command.off': 'Éteindre le chauffage de cette pièce ?',
    'command.set': 'Appliquer la consigne de {celsius} °C ?',
    'command.detail': '. Cette action modifie votre installation.',
    'local.title': 'Commande locale sur un appareil réel',
    'local.resume': 'Rendre la main au mode automatique du thermostat ?',
    'local.resumeOff': 'Appliquer le programme : chauffage éteint jusqu’à {end} ?',
    'local.resumeOn': 'Appliquer le programme : {celsius} °C jusqu’à {end} ?',
    'local.detail': '. Envoyée au bridge par HomeKit, sur le réseau local.',
    'local.held': 'Tado° Manager tient cette consigne pendant la durée choisie, tant qu’il tourne.',
    'local.noResume': 'Jusqu’à : {time}. Sans copie du programme, la pièce gardera ensuite cette température.',
    'failover.title': 'Relais automatique en cas de coupure',
    'failover.message': 'Si internet est coupé, Tado° Manager passera en mode local et appliquera les seuils configurés ainsi que les programmes copiés des autres pièces.',
    'failover.detail': 'La coupure est constatée après environ une minute d’échecs de connexion au serveur tado° (sans consommer de quota). '
      + 'Au retour d’internet, le cloud redevient la référence et Tado° Manager vous propose, pièce par pièce, de rendre la main '
      + 'au programme tado°. Fonctionne tant que Tado° Manager est ouvert.',
    'autopilot.title': 'Pilotage local automatique',
    'roomProgram.title': 'Programmation Tado° Manager',
    'roomProgram.exportTitle': "Exporter la programmation",
    'roomProgram.importTitle': "Importer une programmation",
    'roomProgram.fileType': "Programmation Tado° Manager",
    'roomProgram.allFiles': "Tous les fichiers",
    'roomProgram.fileName': "programmation",
    'roomProgram.confirm': 'Appliquer cette programmation à {room} ?',
    'roomProgram.confirmRemove': 'Désactiver la programmation de {room} ?',
    'roomProgram.detail': 'Fuseau horaire : {timeZone}. Les créneaux pilotent le chauffage par le cloud tant que Tado° Manager tourne. En dehors, tado° reprend la main.',
    'command.resumeProgram': 'Reprendre la programmation Tado° Manager ?',
    'command.cloud': 'Revenir à la programmation cloud ?',
    'command.cloudDetail': 'La programmation Tado° Manager de cette pièce s’arrête et tous ses créneaux sont effacés.',
    'range.until': 'Jusqu’à : {time}. La pièce reprendra ensuite son programme.',
    'range.program': 'La programmation Tado° Manager de cette pièce est en pause pendant ce temps.',
    'range.programNoEnd': 'La programmation Tado° Manager de cette pièce est en pause jusqu’à ce que vous la repreniez depuis « Programme », sur sa carte.',
    'roomProgram.current': 'Une température choisie à la main est en cours dans cette pièce jusqu’à : {time}. Elle passe avant la programmation.',
    'roomProgram.currentNoEnd': 'Une température choisie à la main est en cours dans cette pièce, sans limite. Elle passe avant la programmation.',
    'roomProgram.keep': 'Attendre la fin',
    'roomProgram.now': 'Appliquer maintenant',
    'roomProgram.removeDetail': 'Le programme tado° reprendra la main.',
    'range.title': 'Maintenir la température',
    'range.stops': 'Le maintien automatique de cette pièce sera désactivé.',
    'range.confirm': 'Autoriser Tado° Manager à piloter automatiquement le chauffage de {room} entre {min} et {max} °C ?',
    'range.cloudDetail': 'Les relevés et les commandes utilisent le quota du compte tado°. Chaque commande s’annule automatiquement après 90 minutes.',
    'autopilot.message': 'Tado° Manager appliquera lui-même les programmes copiés, sans demander de confirmation.',
    'autopilot.detail': 'Dès l’activation, les pièces qui suivent un programme reprennent le créneau en cours. Ensuite, une consigne '
      + 'est envoyée à chaque changement de créneau. Une commande faite à la main reste en place jusqu’au créneau suivant. '
      + 'Le pilotage continue fenêtre fermée tant que Tado° Manager tourne (icône dans la barre). Toutes les actions sont notées dans le journal.',
    'migrate.running': 'L’ancienne version (MyTado) est encore ouverte. Quittez-la (menu de son icône, '
      + '« Quitter MyTado »), puis relancez Tado° Manager : ses données seront reprises.',
    'migrate.failed': 'Les données de l’ancienne version (MyTado) n’ont pas pu être reprises : '
      + 'appairage du bridge et session tado° ne sont pas disponibles. Elles restent intactes dans '
      + '{dir}, et la reprise sera retentée au prochain lancement. Le trousseau du système doit être déverrouillé.',
    'dashboard.offline': 'Hors ligne : {names}',
    'dashboard.battery': 'Pile faible : {names}',
    'dashboard.quotaOut': 'Quota tado° épuisé · rechargé vers {time}',
    'dashboard.quotaUnknown': 'Quota tado° : inconnu pour l’instant',
    'dashboard.quota': p => `Quota tado° : ${p.n} requête${fs(p.n)} restante${fs(p.n)} aujourd’hui` + (p.estimated ? ' (estimation)' : ''),
  },
  en: {
    'notice.outage.title': 'Internet down',
    'notice.outage.body': 'Tado° Manager is driving the heating locally with the copied schedules.',
    'notice.online.title': 'Internet back',
    'notice.online.body': 'The tado° cloud takes over again. Open Tado° Manager to reconcile the changes made offline.',
    'notice.onlineLogin.body': 'The tado° cloud takes over again. Sign in again in Tado° Manager to reconcile.',
    'about.title': 'About {name}',
    'about.detail': 'tado° heating control.\nCredit: {credit}',
    'button.close': 'Close',
    'button.cancel': 'Cancel',
    'button.continue': 'Continue',
    'button.confirm': 'Confirm',
    'button.pair': 'Pair',
    'button.forget': 'Forget',
    'button.enable': 'Turn on',
    'tray.outageOn': 'Internet down · local control on',
    'tray.outageOff': 'Internet down · local control stopped',
    'tray.localOn': 'Local mode · automatic control on',
    'tray.localOff': 'Local mode · manual control',
    'tray.cloud': 'tado° cloud mode',
    'tray.idle': 'Not signed in · watching the connection',
    'tray.open': 'Open Tado° Manager',
    'tray.dashboard': 'Dashboard',
    'tray.about': 'About',
    'tray.quit': 'Quit Tado° Manager',
    'login.title': 'tado° sign-in',
    'where.home': 'Home: {home}',
    'where.room': ' · room: {room}',
    'room.name': 'Room {id}',
    'home.name': 'Home {id}',
    'homeAction.away': 'Switch the home to away mode?',
    'homeAction.away.detail': 'All rooms follow their “away” setting until you come back (“Back home” button).',
    'homeAction.home': 'Switch the home back to home mode?',
    'homeAction.home.detail': 'The rooms go back to their home setpoints.',
    'homeAction.off': 'Turn off the heating in all rooms?',
    'homeAction.off.detail': 'Until the next command: the schedule only resumes with “Schedule”.',
    'homeAction.resume': 'Put all rooms back on their schedule?',
    'homeAction.resume.detail': 'The manual commands and the temperature ranges end in every room. Each goes back to its Tado° Manager slot if one is in force, otherwise to the tado° schedule.',
    'homeAction.boost': 'Boost: all rooms at their maximum for 30 minutes?',
    'homeAction.boost.detail': 'Then each room goes back to its schedule.',
    'homeAction.title': 'Command on the whole home',
    'quota.title': 'tado° quota almost reached',
    'quota.message': p => `This reading costs ${p.atLeast ? 'at least ' : ''}${p.requests} request${es(p.requests)} `
      + `and eats into the reserve of ${p.reserve} kept for heating commands.`,
    'quota.detail': p => `${p.remaining} request${es(p.remaining)} left today on this tado° account (all devices and apps together).`,
    'pair.title': 'Pair the tado° bridge with Tado° Manager',
    'pair.message': 'Tado° Manager will become the only HomeKit controller of this bridge.',
    'pair.detail': 'Apple Home, Home Assistant (HomeKit) or any other HomeKit controller already paired must be removed from it '
      + 'first, or the bridge will refuse. Afterwards, they will no longer be able to drive it locally. '
      + 'The pairing code is on the bridge’s label (format 123-45-678).',
    'forget.title': 'Forget the bridge',
    'forget.message': 'Remove Tado° Manager’s HomeKit pairing?',
    'forget.detail': 'Tado° Manager first tries to remove itself from the bridge, which frees it for another controller. '
      + 'If the bridge is unreachable, it will stay reserved: you will then have to reset it (button held for more than 10 s).',
    'command.title': 'Command on a real device',
    'command.resume': 'Resume the automatic schedule?',
    'command.off': 'Turn off the heating in this room?',
    'command.set': 'Apply the setpoint of {celsius} °C?',
    'command.detail': '. This action changes your installation.',
    'local.title': 'Local command on a real device',
    'local.resume': 'Give control back to the thermostat’s automatic mode?',
    'local.resumeOff': 'Apply the schedule: heating off until {end}?',
    'local.resumeOn': 'Apply the schedule: {celsius} °C until {end}?',
    'local.detail': '. Sent to the bridge over HomeKit, on the local network.',
    'local.held': 'Tado° Manager holds this setpoint for the duration chosen, as long as it runs.',
    'local.noResume': 'Until: {time}. Without a copy of the schedule, the room then stays at this temperature.',
    'failover.title': 'Automatic relay during an outage',
    'failover.message': 'If the internet goes down, Tado° Manager will switch to local mode, apply the configured temperature ranges and run copied schedules for the other rooms.',
    'failover.detail': 'The outage is noticed after about a minute of failed connections to the tado° server (without using any quota). '
      + 'When the internet is back, the cloud is the reference again and Tado° Manager offers, room by room, to give control back '
      + 'to the tado° schedule. Works as long as Tado° Manager is open.',
    'autopilot.title': 'Automatic local control',
    'roomProgram.title': 'Tado° Manager schedule',
    'roomProgram.exportTitle': "Export the schedule",
    'roomProgram.importTitle': "Import a schedule",
    'roomProgram.fileType': "Tado° Manager schedule",
    'roomProgram.allFiles': "All files",
    'roomProgram.fileName': "schedule",
    'roomProgram.confirm': 'Apply this schedule to {room}?',
    'roomProgram.confirmRemove': 'Turn off the schedule of {room}?',
    'roomProgram.detail': 'Time zone: {timeZone}. The slots control the heating through the cloud while Tado° Manager runs. Outside them, tado° takes over.',
    'command.resumeProgram': 'Resume the Tado° Manager schedule?',
    'command.cloud': 'Go back to the cloud schedule?',
    'command.cloudDetail': 'The Tado° Manager schedule of this room stops and all its slots are deleted.',
    'range.until': 'Until: {time}. The room then goes back to its schedule.',
    'range.program': 'The Tado° Manager schedule of this room is paused meanwhile.',
    'range.programNoEnd': 'The Tado° Manager schedule of this room is paused until you resume it from Schedule, on its card.',
    'roomProgram.current': 'A temperature chosen by hand is in force in this room until: {time}. It goes before the schedule.',
    'roomProgram.currentNoEnd': 'A temperature chosen by hand is in force in this room, with no limit. It goes before the schedule.',
    'roomProgram.keep': 'Wait for its end',
    'roomProgram.now': 'Apply now',
    'roomProgram.removeDetail': 'The tado° schedule will take over.',
    'range.title': 'Maintain the temperature',
    'range.stops': 'Automatic temperature control of this room will be turned off.',
    'range.confirm': 'Allow Tado° Manager to automatically control the heating in {room} between {min} and {max} °C?',
    'range.cloudDetail': 'Readings and commands use your tado° account’s quota. Each command expires automatically after 90 minutes.',
    'autopilot.message': 'Tado° Manager will apply the copied schedules itself, without asking for confirmation.',
    'autopilot.detail': 'As soon as it is turned on, rooms using a schedule return to the current block. A setpoint '
      + 'is sent at each change of block. A command made by hand stays in place until the next block. '
      + 'Control goes on with the window closed as long as Tado° Manager runs (tray icon). Every action is written in the log.',
    'migrate.running': 'The former version (MyTado) is still open. Quit it (menu of its icon, '
      + '“Quit MyTado”), then start Tado° Manager again: its data will be taken over.',
    'migrate.failed': 'The data of the former version (MyTado) could not be taken over: '
      + 'the bridge pairing and the tado° session are not available. They stay intact in '
      + '{dir}, and the takeover will be tried again at the next start. The system keyring must be unlocked.',
    'dashboard.offline': 'Offline: {names}',
    'dashboard.battery': 'Low battery: {names}',
    'dashboard.quotaOut': 'tado° quota exhausted · refilled around {time}',
    'dashboard.quotaUnknown': 'tado° quota: unknown for now',
    'dashboard.quota': p => `tado° quota: ${p.n} request${es(p.n)} left today` + (p.estimated ? ' (estimate)' : ''),
  },
};

// The texts of a language: t(key, params), with {name} placeholders or a function of the parameters.
export function translator(language) {
  const own = TEXT[language] ?? TEXT.en;
  return (key, params = {}) => {
    const text = Object.hasOwn(own, key) ? own[key] : Object.hasOwn(TEXT.en, key) ? TEXT.en[key] : key;
    if (typeof text === 'function') return text(params);
    return text.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(params, name) ? String(params[name]) : match));
  };
}
