export type LocaleId = 'en' | 'ta' | 'ar';
export type LocaleDirection = 'ltr' | 'rtl';

export const SECURITY_CONSENT_VERSION = 1;

export interface LocaleMessages {
  readonly 'app.title': string;
  readonly 'command.settings': string;
  readonly 'command.palette': string;
  readonly 'command.save': string;
  readonly 'security.cloudConsent': string;
  readonly 'recovery.notBackup': string;
  readonly 'keybindings.conflict': string;
  readonly 'keybindings.reset': string;
  readonly 'settings.localeCoverage': string;
}

export type LocaleKey = keyof LocaleMessages;

const EN_MESSAGES: LocaleMessages = {
  'app.title': 'Wrytrove',
  'command.settings': 'Open Settings',
  'command.palette': 'Open Command Palette',
  'command.save': 'Save',
  'security.cloudConsent': 'Cloud AI requests send selected text to an external provider.',
  'recovery.notBackup': 'Draft recovery is not a substitute for backups.',
  'keybindings.conflict': 'Shortcut {chord} is already assigned to {command}.',
  'keybindings.reset': 'Reset all shortcuts to defaults',
  'settings.localeCoverage':
    'Interface translation is partial: menus and dialogs stay in English for now, and text that falls back to English is marked left-to-right so mixed right-to-left layouts stay readable.',
};

const LOCALE_BUNDLES: Readonly<Record<LocaleId, Partial<LocaleMessages>>> = {
  en: EN_MESSAGES,
  ta: {
    'app.title': 'Wrytrove',
    'command.settings': 'அமைப்புகளைத் திற',
    'command.palette': 'கட்டளைப் பலகையைத் திற',
    'command.save': 'சேமி',
    'settings.localeCoverage':
      'இடைமுக மொழிபெயர்ப்பு பகுதியளவே உள்ளது: பட்டிகள் ஆங்கிலத்திலேயே இருக்கும்; ஆங்கிலத்திற்குத் திரும்பும் உரை இடமிருந்து வலமாகக் குறிக்கப்படும்.',
  },
  ar: {
    'app.title': 'Wrytrove',
    'command.settings': 'فتح الإعدادات',
    'command.palette': 'فتح لوحة الأوامر',
    'command.save': 'حفظ',
    'settings.localeCoverage':
      'الترجمة جزئية: تبقى القوائم والنوافذ بالإنجليزية، والنص الذي يعود إلى الإنجليزية يُعلَّم من اليسار إلى اليمين ليبقى التخطيط المختلط مقروءًا.',
  },
};

/** The locale's name in its own script, for status messages. */
export function localeName(locale: LocaleId): string {
  if (locale === 'ta') return 'தமிழ்';
  if (locale === 'ar') return 'العربية';
  return 'English';
}

export function getDirection(locale: LocaleId): LocaleDirection {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

export function resolveLocale(requested: unknown): LocaleId {
  if (typeof requested !== 'string') return 'en';
  const normalized = requested.trim().toLowerCase().split('-')[0];
  if (normalized === 'ta' || normalized === 'ar' || normalized === 'en') {
    return normalized;
  }
  return 'en';
}

/**
 * One translated string plus where it came from.
 *
 * A locale bundle covers a handful of keys, so most of the interface is English even when the
 * locale is Arabic. Setting `dir="rtl"` on <html> then laid out English text right-to-left, which
 * is the "mixed direction" bug. The extra facts here let the caller mark each string with the
 * direction it is actually written in, and tell the reader that translation is partial.
 */
export interface ResolvedMessage {
  readonly text: string;
  /** Language the text is really written in — not necessarily the requested locale. */
  readonly lang: LocaleId;
  readonly dir: LocaleDirection;
  /** False when the requested locale had no string and English was substituted. */
  readonly translated: boolean;
}

export function resolveMessage(
  locale: LocaleId,
  key: LocaleKey,
  params?: Readonly<Record<string, string>>,
  customOverrides?: unknown,
): ResolvedMessage {
  const overrideMap =
    customOverrides && typeof customOverrides === 'object' && !Array.isArray(customOverrides)
      ? (customOverrides as Record<string, unknown>)
      : null;
  const overrideVal = overrideMap?.[key];
  const bundleVal = LOCALE_BUNDLES[locale]?.[key];
  const fromOverride = typeof overrideVal === 'string' && overrideVal.length > 0;
  const fromBundle = typeof bundleVal === 'string' && bundleVal.length > 0;
  const lang: LocaleId = fromOverride || fromBundle ? locale : 'en';
  const text = t(locale, key, params, customOverrides);
  return { text, lang, dir: getDirection(lang), translated: lang === locale };
}

export function t(
  locale: LocaleId,
  key: LocaleKey,
  params?: Readonly<Record<string, string>>,
  customOverrides?: unknown,
): string {
  const overrideMap =
    customOverrides && typeof customOverrides === 'object' && !Array.isArray(customOverrides)
      ? (customOverrides as Record<string, unknown>)
      : null;

  const overrideVal = overrideMap?.[key];
  const bundleVal = LOCALE_BUNDLES[locale]?.[key];
  let template =
    typeof overrideVal === 'string' && overrideVal.length > 0
      ? overrideVal
      : typeof bundleVal === 'string' && bundleVal.length > 0
        ? bundleVal
        : EN_MESSAGES[key];

  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, v);
    }
  }
  return template;
}
