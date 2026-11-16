import type { Strings } from './en';
import { en } from './en';
import { zhTW } from './zh-TW';

export type UiLanguage = 'en' | 'zh-TW';

export const STRINGS: Readonly<Record<UiLanguage, Strings>> = { en, 'zh-TW': zhTW };

export type { Strings };
