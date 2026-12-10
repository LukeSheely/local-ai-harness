// Voice input (the browser's speech recognition) and reading replies aloud (the browser's speech synthesis).
import { notice } from "./ui.js";

export function initVoice(input, mic) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Speech recognition only works on https or localhost.
  if (!Recognition || !isSecureContext) {
    mic.hidden = true;
    return;
  }
  let rec = null;
  mic.onclick = () => {
    if (rec) return rec.stop();
    rec = new Recognition();
    rec.lang = navigator.language;
    rec.interimResults = true;
    rec.continuous = true;
    const before = input.value.trim();
    rec.onresult = e => {
      const said = [...e.results].map(r => r[0].transcript).join("");
      input.value = before ? `${before} ${said}` : said;
    };
    rec.onerror = e => {
      if (e.error !== "aborted" && e.error !== "no-speech") notice(`Voice input error: ${e.error}`);
    };
    rec.onend = () => {
      rec = null;
      mic.classList.remove("on");
      input.focus();
    };
    rec.start();
    mic.classList.add("on");
  };
}

function plainText(md) {
  return md
    .replace(/```[\s\S]*?(```|$)/g, " (code omitted) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\$+/g, "")
    .replace(/[#*_>~|]/g, "");
}

let speakingButton = null;

export function speak(text, btn) {
  const synth = window.speechSynthesis;
  if (!synth) return notice("This browser can't read aloud.");
  const stopOnly = btn && btn === speakingButton && synth.speaking;
  synth.cancel();
  if (speakingButton) speakingButton.textContent = "Read aloud";
  speakingButton = null;
  if (stopOnly) return;
  const u = new SpeechSynthesisUtterance(plainText(text));
  u.lang = navigator.language;
  if (btn) {
    btn.textContent = "Stop reading";
    speakingButton = btn;
    u.onend = u.onerror = () => {
      btn.textContent = "Read aloud";
      if (speakingButton === btn) speakingButton = null;
    };
  }
  synth.speak(u);
}
