"use client";

import { useServerInsertedHTML } from "next/navigation";
import { useRef } from "react";

// Runs before first paint so a dark-theme visitor never sees a cream flash. It follows the
// same rule as ThemeToggle: a saved choice counts only if the visitor agreed to save one.
const script = `(function(){try{
var d=document.documentElement,m=null;
if(localStorage.getItem("shai-theme-consent")==="granted"){var c=document.cookie.match(/(?:^|; )shai-color-mode=(light|dark)/);m=c&&c[1]}
if(!m)m=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";
d.classList.toggle("dark",m==="dark");d.dataset.theme=m
}catch(e){}})()`;

// Part of the first HTML only. React never renders the script in the browser, where it
// would not run and would log a warning.
export default function ThemeScript() {
  const inserted = useRef(false);
  useServerInsertedHTML(() => {
    if (inserted.current) return null;
    inserted.current = true;
    return <script dangerouslySetInnerHTML={{ __html: script }} />;
  });
  return null;
}
