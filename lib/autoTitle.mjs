// الاسم التلقائي المقترح لملف بلا اسم واضح:
//   «المشروع · نوع المحتوى من المجلد · التاريخ · الرقم»
//   C3907.MP4 في ZL Tours / 05-Raw Videos ← «ZL Tours · فيديو خام · 29 نوفمبر 2026 · 3907»
// يُحسب عند العرض (لا يُخزَّن)، فلا يمكن أن يكتب فوق اسم كتبه موظف. اسم الملف في Drive لا يُمس.
// بحد أقصى ~50 حرفاً (والاسم الكامل في التلميح tooltip).

import { categoryFromFolderName } from "./driveIndex.mjs";

const DATE_FMT = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Riyadh" });

// عبارات كاملة (بعد إزالة الترقيم وتوحيد الحروف)
const PHRASES = {
  "raw videos": "فيديو خام", "raw video": "فيديو خام", "raw footage": "فيديو خام", "footage": "فيديو خام", "raw": "ملفات خام",
  "raw photos": "صور خام", "raw images": "صور خام", "behind the scenes": "كواليس", "bts": "كواليس",
  "social media": "سوشال ميديا", "final videos": "فيديو نهائي", "final video": "فيديو نهائي", "edited videos": "فيديو مونتاج",
  "final cut": "فيديو نهائي", "b roll": "لقطات إضافية", "broll": "لقطات إضافية", "voice over": "تعليق صوتي", "voiceover": "تعليق صوتي",
};
// كلمات: أسماء (نوع المحتوى) وصفات (خام/نهائي…)
const NOUNS = {
  video: "فيديو", videos: "فيديو", clip: "مقاطع", clips: "مقاطع", reel: "ريلز", reels: "ريلز", story: "ستوري", stories: "ستوري",
  photo: "صور", photos: "صور", image: "صور", images: "صور", pictures: "صور", pics: "صور", thumbnails: "صور مصغّرة", thumbnail: "صور مصغّرة",
  drone: "تصوير درون", audio: "صوت", sound: "صوت", music: "موسيقى", voice: "تعليق صوتي", interview: "مقابلات", interviews: "مقابلات",
  design: "تصاميم", designs: "تصاميم", logo: "شعار", logos: "شعارات", brand: "هوية", branding: "هوية", identity: "هوية",
  post: "منشورات", posts: "منشورات", ads: "إعلانات", ad: "إعلانات", banners: "بنرات", banner: "بنرات", poster: "بوستر", posters: "بوسترات",
  assets: "ملفات تصميم", mockups: "موكب", mockup: "موكب", motion: "موشن جرافيك", graphics: "جرافيكس", fonts: "خطوط",
  contract: "عقود", contracts: "عقود", invoice: "فواتير", invoices: "فواتير", report: "تقارير", reports: "تقارير",
  presentation: "عروض", presentations: "عروض", deck: "عروض", proposal: "عروض", proposals: "عروض", profile: "بروفايل",
  documents: "مستندات", document: "مستندات", docs: "مستندات", scripts: "سكربتات", script: "سكربت", minutes: "محاضر", meetings: "اجتماعات",
  exports: "تصدير", export: "تصدير", project: "ملفات المشروع", projects: "ملفات المشاريع", files: "ملفات", misc: "متفرقات",
};
const ADJ = { raw: "خام", final: "نهائي", edited: "مونتاج", edit: "مونتاج", draft: "مسودة", drafts: "مسودات", old: "قديم", new: "جديد", selected: "مختار", approved: "معتمد", original: "أصلي", hd: "HD", "4k": "4K" };

/**
 * نوع المحتوى من اسم مجلد: { label, known }
 *   known=true: نوع معروف («05-Raw Videos» ← «فيديو خام»، «تصاميم» …)
 *   known=false: مجلد وصفي («شيف جورج - زل - قنيف») — label هو أول جزء قبل «-» مختصراً
 */
export function folderKind(name) {
  const raw = String(name || "").trim().replace(/^\d+\s*[-_.)\s]\s*/, "").trim(); // «05-» «05 » «05_» «05)»
  if (!raw) return { label: "", known: false };
  if (/\p{Script=Arabic}/u.test(raw)) {
    const cat = categoryFromFolderName(raw);
    if (cat) return { label: raw.length <= 18 ? raw : cat, known: true };
    return { label: firstPart(raw), known: false, full: raw };
  }
  const norm = raw.toLowerCase().replace(/[_\-.&+]+/g, " ").replace(/\s+/g, " ").trim();
  if (PHRASES[norm]) return { label: PHRASES[norm], known: true };
  const words = norm.split(" ").filter((w) => !/^\d+$/.test(w));
  const nouns = words.map((w) => NOUNS[w]).filter(Boolean);
  const adjs = words.map((w) => ADJ[w]).filter(Boolean);
  if (nouns.length) return { label: [nouns[0], ...adjs].join(" "), known: true };
  return { label: firstPart(raw), known: false, full: raw }; // اسم غير معروف (مكان/شخص): يبقى كما هو مختصراً
}
/** ترجمة اسم مجلد لنوع محتوى عربي: «05-Raw Videos» ← «فيديو خام» */
export const folderLabel = (name) => folderKind(name).label;

// أول جزء من اسم وصفي: «شيف جورج - زل - قنيف» ← «شيف جورج»
export function firstPart(text, max = 22) {
  const head = String(text || "").split(/\s+[-–—|·]\s+|\s*[–—|·]\s*/)[0].trim() || String(text || "").trim();
  return clip(head, max);
}
export const clip = (text, max) => {
  const t = String(text || "").trim().replace(/\s+/g, " ");
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(1, max - 1));
  const sp = cut.lastIndexOf(" ");
  return `${(sp >= max * 0.5 ? cut.slice(0, sp) : cut).trimEnd()}…`; // عند حدود كلمة إن أمكن
};

// نوع المحتوى من نوع الملف (حين لا يوجد مجلد دال): [امتدادات، نمط mime، الاسم]
const TYPE_LABEL = [
  [/\.(mp4|mov|mxf|avi|mts|m2ts|mkv|m4v|insv|webm)$/i, /^video\//, "فيديو"],
  [/\.(jpe?g|png|heic|webp|gif|arw|cr2|cr3|nef|dng|raf|tiff?)$/i, /^image\//, "صورة"],
  [/\.(wav|mp3|m4a|aac|flac|ogg)$/i, /^audio\//, "صوت"],
  [/\.(psd|ai|eps|fig|sketch|xd|indd|svg)$/i, null, "تصميم"],
  [/\.(pptx?|key)$/i, /presentation/, "عرض"],
  [/\.(xlsx?|csv|numbers)$/i, /spreadsheet/, "جدول"],
  [/\.(pdf|docx?|txt|rtf|pages)$/i, /pdf|document|msword/, "مستند"],
];
export function typeLabel(name, mime) {
  for (const [ext, mt, label] of TYPE_LABEL) if (ext.test(String(name || "")) || (mt && mt.test(String(mime || "")))) return label;
  return "ملف";
}

/** الرقم المميِّز من اسم الملف (آخر سلسلة أرقام ≥ 2) وإلا تسلسل رقم الأرشفة */
export function fileNumber(name, archiveCode = "") {
  const stem = String(name || "").replace(/\.[^.]*$/, "");
  const runs = stem.match(/\d{2,}/g);
  if (runs) return runs[runs.length - 1];
  const seq = String(archiveCode || "").match(/-(\d{4})$/);
  return seq ? seq[1] : "";
}

export function fmtTitleDate(iso) {
  const t = Date.parse(iso || "");
  return Number.isNaN(t) ? "" : DATE_FMT.format(new Date(t));
}

export const MAX_TITLE = 50;

// المجلدات بين المشروع والملف (الأقرب للملف أولاً): «seem / ZL.Tours / 05-Raw Videos / شيف جورج / C3907.MP4»
function innerFolders(r) {
  const segs = String(r.drive_path || "").split(" / ").filter(Boolean);
  return segs.length >= 4 ? segs.slice(2, -1).reverse() : [];
}
function projectOf(r) {
  if (r.project) return r.project;
  const segs = String(r.drive_path || "").split(" / ").filter(Boolean);
  return segs.length >= 3 ? segs[1] : "";
}

// ---------- الروابط (روابط المهام والاجتماعات) ----------
export const isLinkRow = (r) => r?.source === "task_link" || r?.source === "meeting" || r?.source === "link" || r?.storage === "external";
export const looksLikeUrl = (s) => /^https?:\/\//i.test(String(s || "").trim());

/** معرّف ملف Drive من رابطه (file/d/<id> · open?id=<id> · document|spreadsheets|presentation/d/<id>) */
export function driveIdFromUrl(url) {
  const u = String(url || "");
  if (!/^https?:\/\/(drive|docs)\.google\.com\//i.test(u)) return "";
  const m = u.match(/\/d\/([A-Za-z0-9_-]{6,})/) || u.match(/[?&]id=([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : "";
}

const HOSTS = [
  [/drive\.google\.com\/drive\/(u\/\d+\/)?folders\//i, "مجلد Google Drive"],
  [/drive\.google\.com/i, "رابط Google Drive"],
  [/docs\.google\.com\/document/i, "مستند Google"],
  [/docs\.google\.com\/spreadsheets/i, "جدول Google"],
  [/docs\.google\.com\/presentation/i, "عرض Google"],
  [/docs\.google\.com\/forms|forms\.gle/i, "نموذج Google"],
  [/(youtube\.com|youtu\.be)/i, "رابط YouTube"], [/vimeo\.com/i, "رابط Vimeo"],
  [/figma\.com/i, "رابط Figma"], [/canva\.com/i, "رابط Canva"], [/dropbox\.com/i, "رابط Dropbox"],
  [/(wetransfer\.com|we\.tl)/i, "رابط WeTransfer"], [/notion\.(so|site)/i, "رابط Notion"],
  [/instagram\.com/i, "رابط Instagram"], [/tiktok\.com/i, "رابط TikTok"], [/(x|twitter)\.com/i, "رابط X"],
  [/(meet\.google\.com|zoom\.us|teams\.microsoft\.com)/i, "رابط اجتماع"],
];
/** نوع الرابط والنطاق مختصراً: «رابط Google Drive»، «رابط Figma»، أو «رابط example.com» */
export function linkLabel(url) {
  const u = String(url || "");
  for (const [re, label] of HOSTS) if (re.test(u)) return label;
  try { return `رابط ${new URL(u).hostname.replace(/^www\./, "")}`; } catch { return "رابط"; }
}

/**
 * ما يظهر في عمود «اسم الملف»: الاسم الأصلي، أو — لرابط بلا عنوان — نوع الرابط مختصراً،
 * أو اسم ملف Drive المرتبط إن كان موجوداً في الفهرس. (الرابط الكامل يبقى في زر الفتح)
 * @returns {{ label: string, sub: string }}
 */
export function fileLabel(r, linkedDrive = null) {
  if (!isLinkRow(r) || !looksLikeUrl(r.name)) return { label: r.name || "", sub: "" };
  if (linkedDrive) return { label: linkedDrive.name || linkLabel(r.url || r.name), sub: linkLabel(r.url || r.name) };
  return { label: linkLabel(r.url || r.name), sub: "" };
}

/** نوع المحتوى للاسم التلقائي */
function kindOf(r) {
  if (isLinkRow(r)) {
    // عنوان الرابط إن وُجد، وإلا اسم المهمة (روابط المهام) أو عنوان الاجتماع (محفوظ في note)
    if (r.name && !looksLikeUrl(r.name)) return { label: r.name, number: false };
    const ctx = r.source === "meeting" ? r.note : r.task_title;
    return { label: ctx || linkLabel(r.url || r.name), number: false };
  }
  const folders = innerFolders(r).map(folderKind);
  const known = folders.find((f) => f.known);
  if (known) return { label: known.label, number: true, fixed: true };
  if (folders[0]?.label) return { label: folders[0].label, fullLabel: folders[0].full, number: true }; // مجلد وصفي: أول جزء مختصراً
  if (r.source === "task_comment" || r.source === "chat") return { label: "مرفق محادثة", number: true, fixed: true };
  return { label: typeLabel(r.name, r.mime), number: true, fixed: true };
}

/**
 * «المشروع · نوع المحتوى · التاريخ · الرقم» — { short (≤ ~50 حرف للعرض), full (للتلميح) }
 */
export function autoTitleParts(r) {
  const project = projectOf(r);
  const { label, number, fixed, fullLabel } = kindOf(r);
  const date = fmtTitleDate(r.captured_at || r.uploaded_at);
  const num = number ? fileNumber(r.name, r.archive_code) : "";
  const join = (p, k) => [p, k, date, num].filter(Boolean).join(" · ");
  const full = join(project, fullLabel || label);
  // نختصر اسم المشروع أولاً، ثم النص الوصفي فقط (أنواع المحتوى المعروفة قصيرة ولا تُقصّ)
  let proj = project, kind = label, short = join(project, label);
  if (short.length > MAX_TITLE) { proj = clip(project, 14); short = join(proj, kind); }
  if (short.length > MAX_TITLE && !fixed) { kind = clip(label, Math.max(8, MAX_TITLE - join(proj, "").length - 3)); short = join(proj, kind); }
  return { short, full };
}
export const autoTitle = (r) => autoTitleParts(r).short;
