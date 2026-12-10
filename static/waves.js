// PSP XMB-style background: a month-colored gradient with slowly moving ribbons of light.

// [top, bottom] gradient colors, roughly matching the PSP's monthly XMB colors.
export const THEMES = {
  january: ["#a3abb5", "#4a525c"], february: ["#c2a540", "#5c4a12"], march: ["#8fb83c", "#3d5a12"],
  april: ["#d690bd", "#7a3a66"], may: ["#3fb072", "#0f5a35"], june: ["#a06ed6", "#4a2a7a"],
  july: ["#3cb5b5", "#0f5a5c"], august: ["#3f8fdc", "#123f7a"], september: ["#6e5ed6", "#2a2280"],
  october: ["#cc8a2e", "#6a3a0a"], november: ["#a06e4e", "#4a2e1e"], december: ["#cc4a3e", "#6a1414"],
};
const MONTHS = Object.keys(THEMES);

export function applyTheme(name) {
  const [top, bottom] = THEMES[name] || THEMES[MONTHS[new Date().getMonth()]];
  document.body.style.setProperty("--bg-top", top);
  document.body.style.setProperty("--bg-bottom", bottom);
}

const canvas = document.getElementById("waves");
const ctx = canvas.getContext("2d");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Each ribbon is a band between two sine curves; the lines are thin highlights along it.
const RIBBONS = [
  { y: 0.55, amp: 0.06, freq: 1.3, speed: 0.10, width: 0.10, alpha: 0.10 },
  { y: 0.60, amp: 0.05, freq: 1.7, speed: -0.07, width: 0.06, alpha: 0.08 },
  { y: 0.58, amp: 0.08, freq: 0.9, speed: 0.05, width: 0.14, alpha: 0.05 },
];

function curve(r, t, x, w, h, offset) {
  const k = (x / w) * Math.PI * 2 * r.freq;
  return h * (r.y + r.amp * Math.sin(k + t * r.speed * 6 + offset) + r.amp * 0.4 * Math.sin(k * 2.3 - t * r.speed * 4));
}

function draw(time) {
  const t = time / 1000, dpr = devicePixelRatio || 1;
  const w = innerWidth, h = innerHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const step = 8;
  for (const r of RIBBONS) {
    ctx.beginPath();
    for (let x = 0; x <= w + step; x += step) ctx.lineTo(x, curve(r, t, x, w, h, 0));
    for (let x = w + step; x >= 0; x -= step) ctx.lineTo(x, curve(r, t, x, w, h, 0.8) + r.width * h * 0.5);
    ctx.closePath();
    ctx.fillStyle = `rgba(255,255,255,${r.alpha})`;
    ctx.fill();
    ctx.beginPath();
    for (let x = 0; x <= w + step; x += step) ctx.lineTo(x, curve(r, t, x, w, h, 0));
    ctx.strokeStyle = `rgba(255,255,255,${r.alpha * 3})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  if (!still) requestAnimationFrame(draw);
}

addEventListener("resize", () => still && draw(0));
requestAnimationFrame(draw);
