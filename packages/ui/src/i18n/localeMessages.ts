import { discoveryEn, discoveryZh } from "./discoveryMessages.js";
import type { Locale } from "@zcode/shared";
import zhCN from "./locales/zh-CN.js";
import enUS from "./locales/en-US.js";
import jaJP from "./locales/ja-JP.js";
import ruRU from "./locales/ru-RU.js";
import koKR from "./locales/ko-KR.js";
import esES from "./locales/es-ES.js";
import ptBR from "./locales/pt-BR.js";
import idID from "./locales/id-ID.js";
import hiIN from "./locales/hi-IN.js";
import trTR from "./locales/tr-TR.js";

/**
 * 语言 → 翻译消息映射。IntlProvider 与 ErrorBoundary 共用这一份。
 * 中英以外的文案表可能缺 key（例如官方版本安全校验文案只有中英），缺失时先回退 en-US，
 * 避免界面直接露出 key；中文表是完整的，不需要合并。
 */
export const LOCALE_MESSAGES: Record<Locale, Record<string, string>> = {
  "zh-CN": { ...zhCN, ...discoveryZh },
  "en-US": { ...enUS, ...discoveryEn },
  "ja-JP": { ...enUS, ...discoveryEn, ...jaJP },
  "ko-KR": { ...enUS, ...discoveryEn, ...koKR },
  "es-ES": { ...enUS, ...discoveryEn, ...esES },
  "pt-BR": { ...enUS, ...discoveryEn, ...ptBR },
  "ru-RU": { ...enUS, ...discoveryEn, ...ruRU },
  "id-ID": { ...enUS, ...discoveryEn, ...idID },
  "hi-IN": { ...enUS, ...discoveryEn, ...hiIN },
  "tr-TR": { ...enUS, ...discoveryEn, ...trTR },
};
