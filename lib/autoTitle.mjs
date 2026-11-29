// الاسم التلقائي المقترح لملف بلا اسم واضح:
//   «المشروع · نوع المحتوى من المجلد · التاريخ · الرقم»
//   C3907.MP4 في ZL Tours / 05-Raw Videos ← «ZL Tours · فيديو خام · 29 نوفمبر 2026 · 3907»
// يُحسب عند العرض (لا يُخزَّن)، فلا يمكن أن يكتب فوق اسم كتبه موظف. اسم الملف في Drive لا يُمس.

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

/** ترجمة اسم مجلد لنوع محتوى عربي: «05-Raw Videos» ← «فيديو خام». العربي يبقى كما هو بلا الترقيم. */
export function folderLabel(name) {
  const raw = String(name || "").trim().replace(/^\d+\s*[-_.)\s]\s*/, "").trim(); // «05-» «05 » «05_» «05)»
  if (!raw) return "";
  if (/\p{Script=Arabic}/u.test(raw)) return raw;
  const norm = raw.toLowerCase().replace(/[_\-.&+]+/g, " ").replace(/\s+/g, " ").trim();
  if (PHRASES[norm]) return PHRASES[norm];
  const words = norm.split(" ").filter((w) => !/^\d+$/.test(w));
  const nouns = words.map((w) => NOUNS[w]).filter(Boolean);
  const adjs = words.map((w) => ADJ[w]).filter(Boolean);
  if (nouns.length) return [nouns[0], ...adjs].join(" ");
  return raw; // اسم إنجليزي غير معروف (مثلاً اسم مكان): يبقى كما هو
}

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

/** مجلد الملف المباشر من مسار Drive («seem / ZL Tours / 05-Raw Videos / C3907.MP4») — "" إن كان تحت المشروع مباشرة */
function parentFolder(r) {
  const segs = String(r.drive_path || "").split(" / ").filter(Boolean);
  // الجذر / المشروع / … / الملف: المجلد الدال هو ما قبل الملف إن كان أعمق من مجلد المشروع
  return segs.length >= 4 ? segs[segs.length - 2] : "";
}
function projectOf(r) {
  if (r.project) return r.project;
  const segs = String(r.drive_path || "").split(" / ").filter(Boolean);
  return segs.length >= 3 ? segs[1] : "";
}

/** «المشروع · نوع المحتوى · التاريخ · الرقم» */
export function autoTitle(r) {
  const folder = folderLabel(parentFolder(r));
  const cat = r.category && !["أخرى", "محادثة"].includes(r.category) ? r.category : "";
  const kind = folder || (r.source === "task_comment" || r.source === "chat" ? "مرفق محادثة" : "") || typeLabel(r.name, r.mime) || cat;
  return [projectOf(r), kind, fmtTitleDate(r.captured_at || r.uploaded_at), fileNumber(r.name, r.archive_code)].filter(Boolean).join(" · ");
}
