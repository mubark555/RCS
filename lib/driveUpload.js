"use client";

// رفع ملف إلى مجلد المشروع في Google Drive (نفس قاعدة صفحة Drive):
//   <المجلد الرئيسي> / <المشروع أو مجلده المربوط> / <التصنيف> / الملف
// يرجع null إن لم يكن Drive مربوطاً أو لا يملك المستخدم صلاحية الرفع فيه.
import { driveReal, driveStatus } from "./driveClient";
import { drivePathFor } from "./drivePaths";
import { appSettings, isCloud } from "./store";

export async function projectDriveTarget({ project, category }) {
  if (!isCloud) return null;
  const st = await driveStatus().catch(() => ({ ready: false }));
  if (!st?.ready) return null;
  const map = (await appSettings.get("drive_map").catch(() => null)) || {};
  const names = drivePathFor({ project, category });
  const mapped = map[names[0]];
  return {
    parent: mapped || "root",
    rest: mapped ? names.slice(1) : names,
    label: [st.rootName, ...names].filter(Boolean).join(" / "),
  };
}

export async function uploadToProjectDrive(file, { project, category }) {
  const target = await projectDriveTarget({ project, category });
  if (!target) return null;
  const r = await driveReal.upload(file, target.rest, "", target.parent);
  return { ...r, label: target.label };
}
