"use client";

// «إيقاف الإشعارات المنبثقة» — قرار لكل موظف لنفسه (الإشعارات تظل تصل للجرس).
// يُحفظ لكل مستخدم سحابياً (app_settings) حتى يبقى اختياره على أي جهاز، مع نسخة محلية للسرعة.

import { useEffect, useState } from "react";
import { appSettings } from "./store";

const EVT = "toast:muted";
const keyOf = (id) => `toast_muted_${id}`;
const lsKey = (id) => `sp_toast_muted_${id}`;

function readCache(id) {
  try { return window.localStorage.getItem(lsKey(id)) === "1"; } catch { return false; }
}

export function setToastMuted(id, on) {
  if (!id) return;
  try { window.localStorage.setItem(lsKey(id), on ? "1" : "0"); } catch {}
  window.dispatchEvent(new CustomEvent(EVT, { detail: { id, on } }));
  appSettings.set(keyOf(id), !!on).catch(() => {});
}

// [موقوفة؟, تغيير] لمستخدم بمعرّفه
export function useToastMuted(id) {
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!id) { setMuted(false); return; }
    setMuted(readCache(id));
    let live = true;
    appSettings.get(keyOf(id)).then((v) => {
      if (!live || typeof v !== "boolean") return;
      setMuted(v);
      try { window.localStorage.setItem(lsKey(id), v ? "1" : "0"); } catch {}
    }).catch(() => {});
    const onEvt = (e) => { if (e.detail?.id === id) setMuted(!!e.detail.on); };
    window.addEventListener(EVT, onEvt);
    return () => { live = false; window.removeEventListener(EVT, onEvt); };
  }, [id]);
  return [muted, (on) => setToastMuted(id, on)];
}
