// Animated visual guide for every game: shown when tapping "?" on a game card.
// All illustrations are original simple SVG + CSS animations (no external art).

import { t } from './i18n.js?v=55d528e4';

// Reusable mini Pokéball toy centered at (0, 0) with radius r
function ball(r = 16) {
  const b = Math.max(2, r * 0.14);
  const c = r * 0.3;
  return `<g class="gh-ball">
    <circle r="${r}" fill="#fff" stroke="#1d1d1f" stroke-width="${b}"/>
    <path d="M ${-r} 0 A ${r} ${r} 0 0 1 ${r} 0 Z" fill="#e3350d" stroke="#1d1d1f" stroke-width="${b}"/>
    <line x1="${-r}" y1="0" x2="${r}" y2="0" stroke="#1d1d1f" stroke-width="${b * 1.25}"/>
    <circle r="${c}" fill="#fff" stroke="#1d1d1f" stroke-width="${b * 0.9}"/>
  </g>`;
}

// Cute friendly little kid figure centered horizontally at x, feet around y+48
function kid(x, y, shirt) {
  return `<g transform="translate(${x} ${y})">
    <circle cx="0" cy="0" r="14" fill="#ffd7b5" stroke="#1d1d1f" stroke-width="2.5"/>
    <circle cx="-4.5" cy="-1.5" r="1.8" fill="#1d1d1f"/>
    <circle cx="4.5" cy="-1.5" r="1.8" fill="#1d1d1f"/>
    <path d="M -5 4.5 Q 0 9 5 4.5" fill="none" stroke="#1d1d1f" stroke-width="2" stroke-linecap="round"/>
    <path d="M -13 38 C -13 20 -10 15 0 15 C 10 15 13 20 13 38 Z" fill="${shirt}" stroke="#1d1d1f" stroke-width="2.5" stroke-linejoin="round"/>
  </g>`;
}

function star(x, y, s = 8, color = '#ffcb05') {
  return `<path transform="translate(${x} ${y}) scale(${s / 10})" d="M0-10 L2.6-3.2 L10-3 L4 1.8 L6 9 L0 4.8 L-6 9 L-4 1.8 L-10-3 L-2.6-3.2 Z" fill="${color}" stroke="#1d1d1f" stroke-width="1.3" stroke-linejoin="round"/>`;
}

const SCENES = {
  hot_potato: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-hot-potato" aria-hidden="true">
      <line x1="20" y1="145" x2="260" y2="145" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      ${kid(64, 98, '#3b82f6')}
      ${kid(216, 98, '#22c55e')}
      <g class="hp-notes" fill="var(--ink)" font-size="18" font-weight="800">
        <text x="112" y="42" class="hp-n1">♪</text>
        <text x="148" y="34" class="hp-n2">♫</text>
        <text x="176" y="48" class="hp-n3">♪</text>
      </g>
      <g class="hp-ball">
        <g class="hp-shake">${ball(16)}</g>
      </g>
      <g transform="translate(200 100)">
        <g class="hp-boom">
          <path d="M0-36 L9-14 L32-24 L17-5 L38 6 L15 10 L24 32 L4 17 L-8 36 L-10 14 L-32 22 L-16 4 L-36-10 L-13-12 L-22-32 L-3-16 Z"
                fill="#ffcb05" stroke="#e3350d" stroke-width="3" stroke-linejoin="round"/>
          <text x="0" y="6" text-anchor="middle" font-size="14" font-weight="900" fill="#e3350d">BOOM!</text>
        </g>
      </g>
    </svg>`,

  pass_to: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-pass-to" aria-hidden="true">
      <line x1="20" y1="146" x2="260" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <g transform="translate(52 112)"><circle r="24" class="pt-ring pt-r1" fill="none" stroke="#ef4444" stroke-width="4"/></g>
      <g transform="translate(140 112)"><circle r="24" class="pt-ring pt-r2" fill="none" stroke="#3b82f6" stroke-width="4"/></g>
      <g transform="translate(228 112)"><circle r="24" class="pt-ring pt-r3" fill="none" stroke="#f59e0b" stroke-width="4"/></g>
      ${kid(52, 98, '#ef4444')}
      ${kid(140, 98, '#3b82f6')}
      ${kid(228, 98, '#f59e0b')}
      <g transform="translate(140 34)">
        <g class="pt-bubble">
          <rect x="-28" y="-18" width="56" height="30" rx="14" fill="var(--card)" stroke="var(--ink)" stroke-width="2.5"/>
          <path d="M-6 12 L0 20 L6 12 Z" fill="var(--card)" stroke="var(--ink)" stroke-width="2.5" stroke-linejoin="round"/>
          <circle cx="0" cy="-3" r="8" class="pt-dot"/>
        </g>
      </g>
      <g class="pt-ball">${ball(14)}</g>
    </svg>`,

  catch: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-catch" aria-hidden="true">
      <line x1="20" y1="146" x2="260" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <path d="M 58 106 Q 140 6 222 106" fill="none" stroke="var(--line)" stroke-width="2.5" stroke-dasharray="6 6"/>
      ${kid(50, 98, '#22c55e')}
      ${kid(230, 98, '#a855f7')}
      <g class="ca-notes" font-size="16" font-weight="800" fill="#22c55e">
        <text x="104" y="62" class="ca-n1">♪</text>
        <text x="136" y="38" class="ca-n2">♫</text>
        <text x="172" y="54" class="ca-n3">♪</text>
      </g>
      <g class="ca-ball">${ball(16)}</g>
      <g transform="translate(226 86)">
        <g class="ca-stars">
          ${star(-20, 0, 8, '#ffcb05')}
          ${star(8, -14, 6, '#38bdf8')}
          ${star(18, 12, 7, '#ffcb05')}
        </g>
      </g>
    </svg>`,

  freeze_dance: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-freeze" aria-hidden="true">
      <line x1="36" y1="146" x2="244" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <g class="fd-notes" font-size="22" font-weight="800">
        <text x="64" y="58" fill="#ec4899" class="fd-n1">♪</text>
        <text x="196" y="52" fill="#8b5cf6" class="fd-n2">♫</text>
        <text x="82" y="92" fill="#f59e0b" class="fd-n3">♫</text>
        <text x="208" y="88" fill="#3b82f6" class="fd-n4">♪</text>
      </g>
      <g transform="translate(140 32)">
        <g class="fd-ice">
          <g stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round">
            <line x1="0" y1="-16" x2="0" y2="16"/>
            <line x1="-14" y1="-8" x2="14" y2="8"/>
            <line x1="-14" y1="8" x2="14" y2="-8"/>
          </g>
          <circle r="4" fill="#e0f2fe" stroke="#38bdf8" stroke-width="2"/>
        </g>
      </g>
      <g transform="translate(140 96)">
        <g class="fd-dancer">
          ${kid(0, 0, '#ec4899')}
          <g transform="translate(20 20)">${ball(11)}</g>
        </g>
      </g>
      <g transform="translate(196 94)">
        <g class="fd-ok">
          <circle r="14" fill="#22c55e" stroke="#1d1d1f" stroke-width="2"/>
          <path d="M-5.5 0 L-1.5 4.5 L6.5-4.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g class="fd-bad">
          <circle r="14" fill="#ef4444" stroke="#1d1d1f" stroke-width="2"/>
          <path d="M-5-5 L5 5 M5-5 L-5 5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
        </g>
      </g>
    </svg>`,

  shake_it: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-shake" aria-hidden="true">
      <g class="sh-lines" fill="none" stroke="var(--muted)" stroke-width="3" stroke-linecap="round">
        <path d="M 62 70 Q 52 90 62 110"/>
        <path d="M 48 64 Q 34 90 48 116"/>
        <path d="M 158 70 Q 168 90 158 110"/>
        <path d="M 172 64 Q 186 90 172 116"/>
      </g>
      <g transform="translate(110 90)">
        <g class="sh-ball">${ball(28)}</g>
      </g>
      <g transform="translate(214 34)">
        <rect x="0" y="0" width="24" height="106" rx="12" fill="var(--bg)" stroke="var(--ink)" stroke-width="2.5"/>
        <clipPath id="gh-sh-clip"><rect x="3" y="3" width="18" height="100" rx="9"/></clipPath>
        <g clip-path="url(#gh-sh-clip)">
          <rect x="3" y="3" width="18" height="100" class="sh-meter"/>
        </g>
      </g>
      <g transform="translate(226 24)">
        <g class="sh-stars">
          ${star(-26, 4, 8, '#ffcb05')}
          ${star(0, -6, 9, '#f97316')}
          ${star(24, 8, 7, '#ffcb05')}
        </g>
      </g>
    </svg>`,

  flight: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-flight" aria-hidden="true">
      <rect x="108" y="12" width="158" height="146" rx="14" fill="#1e3a5f" stroke="var(--line)" stroke-width="2"/>
      <g transform="translate(187 44)">
        <g class="fl-foe">
          <ellipse cx="-14" cy="0" rx="10" ry="6" fill="#38bdf8" stroke="#1d1d1f" stroke-width="2"/>
          <ellipse cx="14" cy="0" rx="10" ry="6" fill="#38bdf8" stroke="#1d1d1f" stroke-width="2"/>
          <circle r="10" fill="#7dd3fc" stroke="#1d1d1f" stroke-width="2"/>
          <circle cx="-3" cy="-2" r="1.8" fill="#1d1d1f"/><circle cx="3" cy="-2" r="1.8" fill="#1d1d1f"/>
        </g>
      </g>
      <g transform="translate(187 116)">
        <circle r="6" class="fl-shot" fill="#ffcb05" stroke="#1d1d1f" stroke-width="2"/>
      </g>
      <g transform="translate(187 128)">
        <g class="fl-ship">
          <path d="M0-16 L16 10 L5 6 L0 12 L-5 6 L-16 10 Z" fill="#ef4444" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
        </g>
      </g>
      <g transform="translate(187 44)">
        <g class="fl-spark">${star(0, 0, 10, '#ffcb05')}</g>
      </g>
      <g transform="translate(54 88)">
        <path d="M-36 0 L-26-7 L-26 7 Z" fill="var(--muted)" opacity=".7"/>
        <path d="M36 0 L26-7 L26 7 Z" fill="var(--muted)" opacity=".7"/>
        <g class="fl-tilt">${ball(20)}</g>
      </g>
    </svg>`,

  runner: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-runner" aria-hidden="true">
      <clipPath id="gh-rn-clip"><rect x="98" y="14" width="168" height="142" rx="14"/></clipPath>
      <rect x="98" y="14" width="168" height="142" rx="14" fill="#bfe8ff" stroke="var(--line)" stroke-width="2"/>
      <g clip-path="url(#gh-rn-clip)">
        <rect x="98" y="122" width="168" height="34" fill="#52b768"/>
        <g transform="translate(245 118)">
          <g class="rn-rock">
            <path d="M-12 6 Q-10-10 0-10 Q11-10 12 6 Z" fill="#78716c" stroke="#1d1d1f" stroke-width="2"/>
          </g>
        </g>
        <g transform="translate(240 112)">
          <g class="rn-foe">
            <circle r="11" fill="#f59e0b" stroke="#1d1d1f" stroke-width="2"/>
            <circle cx="-3" cy="-2" r="1.7" fill="#1d1d1f"/><circle cx="3" cy="-2" r="1.7" fill="#1d1d1f"/>
          </g>
        </g>
        <g transform="translate(148 106)">
          <g class="rn-shot">${ball(7)}</g>
        </g>
        <g transform="translate(136 90)">
          <g class="rn-hero">
            <circle cx="0" cy="0" r="9" fill="#ffd7b5" stroke="#1d1d1f" stroke-width="2"/>
            <path d="M-10-5 Q0-16 10-5 Z" fill="#e3350d" stroke="#1d1d1f" stroke-width="1.8"/>
            <rect x="-7" y="9" width="14" height="18" rx="5" fill="#2563eb" stroke="#1d1d1f" stroke-width="2"/>
          </g>
        </g>
      </g>
      <rect x="98" y="14" width="168" height="142" rx="14" fill="none" stroke="var(--line)" stroke-width="2"/>
      <g transform="translate(48 22)">
        <path d="M0 0 L-8 12 L-3 12 L-3 24 L3 24 L3 12 L8 12 Z" fill="#22c55e" class="rn-arrow"/>
      </g>
      <g transform="translate(48 94)">
        <g class="rn-kid">
          ${kid(0, 0, '#2563eb')}
          <g transform="translate(0 20)">${ball(11)}</g>
        </g>
      </g>
    </svg>`,

  who_comes_out: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-who" aria-hidden="true">
      <line x1="20" y1="146" x2="260" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <polygon points="154,126 116,44 192,44" fill="#ef4444" class="wh-beam"/>
      <g transform="translate(154 62)">
        <g class="wh-mon">
          <circle r="24" fill="#ffcb05" stroke="#1d1d1f" stroke-width="2.5"/>
          <path d="M-16-18 L-24-34 L-6-23 Z M16-18 L24-34 L6-23 Z" fill="#ffcb05" stroke="#1d1d1f" stroke-width="2.5" stroke-linejoin="round"/>
          <text x="0" y="9" text-anchor="middle" font-size="24" font-weight="900" fill="#1d1d1f">?</text>
        </g>
      </g>
      <g class="wh-stars">
        ${star(114, 48, 7, '#ffcb05')}
        ${star(194, 44, 8, '#38bdf8')}
        ${star(188, 84, 6, '#ffcb05')}
      </g>
      <g class="wh-ball-pos">
        <g class="wh-spin">${ball(17)}</g>
      </g>
      <g transform="translate(154 128)">
        <circle r="11" class="wh-tap" fill="none" stroke="#ef4444" stroke-width="3"/>
      </g>
    </svg>`,

  music: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-music" aria-hidden="true">
      <g class="mu-notes" font-size="22" font-weight="800">
        <text x="92" y="54" fill="#a855f7" class="mu-n1">♪</text>
        <text x="136" y="38" fill="#ec4899" class="mu-n2">♫</text>
        <text x="176" y="52" fill="#3b82f6" class="mu-n3">♪</text>
      </g>
      <g transform="translate(140 76)">
        <g class="mu-ball">${ball(24)}</g>
      </g>
      <g font-size="13" font-weight="800" text-anchor="middle">
        <g transform="translate(54 138)">
          <g class="mu-b1">
            <rect x="-38" y="-17" width="76" height="34" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/>
            <text x="0" y="5" fill="var(--ink)">1× ● ⏭</text>
          </g>
        </g>
        <g transform="translate(140 138)">
          <g class="mu-b2">
            <rect x="-38" y="-17" width="76" height="34" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/>
            <text x="0" y="5" fill="var(--ink)">2× ● ⏮</text>
          </g>
        </g>
        <g transform="translate(226 138)">
          <g class="mu-b3">
            <rect x="-38" y="-17" width="76" height="34" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/>
            <text x="0" y="5" fill="var(--ink)">●― ⏹</text>
          </g>
        </g>
      </g>
    </svg>`,

  pokedex: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-pokedex" aria-hidden="true">
      ${kid(58, 92, '#ef4444')}
      <g class="px-in" fill="none" stroke="#3b82f6" stroke-width="3" stroke-linecap="round">
        <path d="M 90 80 Q 98 90 90 100"/>
        <path d="M 102 72 Q 114 90 102 108"/>
        <path d="M 114 66 Q 128 90 114 114"/>
      </g>
      <g class="px-dots" fill="var(--muted)">
        <circle cx="152" cy="40" r="5" class="px-d1"/>
        <circle cx="170" cy="40" r="5" class="px-d2"/>
        <circle cx="188" cy="40" r="5" class="px-d3"/>
      </g>
      <g class="px-out" fill="none" stroke="#22c55e" stroke-width="3.2" stroke-linecap="round">
        <path d="M 206 76 Q 216 90 206 104"/>
        <path d="M 218 68 Q 232 90 218 112"/>
        <path d="M 230 60 Q 248 90 230 120"/>
      </g>
      <g transform="translate(170 92)">
        <circle r="30" class="px-glow" fill="#ef4444"/>
        ${ball(24)}
      </g>
      <g transform="translate(170 132)">
        <g class="px-hold">
          <circle r="9" fill="#3b82f6" opacity=".25"/>
          <circle r="4.5" fill="#3b82f6"/>
        </g>
      </g>
    </svg>`,

  hide_seek: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-hide" aria-hidden="true">
      <line x1="20" y1="146" x2="260" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <g transform="translate(208 124)">${ball(16)}</g>
      <g class="hs-bush" transform="translate(208 126)">
        <circle cx="-18" cy="4" r="18" fill="#22c55e" stroke="#1d1d1f" stroke-width="2.5"/>
        <circle cx="18" cy="4" r="18" fill="#22c55e" stroke="#1d1d1f" stroke-width="2.5"/>
        <circle cx="0" cy="-6" r="22" fill="#22c55e" stroke="#1d1d1f" stroke-width="2.5"/>
        <rect x="-32" y="10" width="64" height="12" fill="#22c55e"/>
        <line x1="-36" y1="20" x2="36" y2="20" stroke="#1d1d1f" stroke-width="2.5" stroke-linecap="round"/>
      </g>
      <g class="hs-wave" fill="none" stroke="#ff6b6b" stroke-width="3" stroke-linecap="round">
        <path d="M 184 90 Q 176 96 184 104"/>
        <path d="M 172 82 Q 160 96 172 112"/>
        <text x="194" y="84" fill="#ff6b6b" stroke="none" font-size="18" font-weight="800">♪</text>
      </g>
      <g class="hs-kid">${kid(0, 98, '#3b82f6')}</g>
      <g transform="translate(208 72)">
        <g class="hs-stars">
          ${star(-20, 6, 8, '#ffcb05')}
          ${star(0, -10, 9, '#ff6b6b')}
          ${star(22, 6, 7, '#38bdf8')}
        </g>
      </g>
    </svg>`,

  echo: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-echo" aria-hidden="true">
      ${kid(58, 92, '#ec4899')}
      <g class="ec-in" fill="none" stroke="#3b82f6" stroke-width="3" stroke-linecap="round">
        <path d="M 90 80 Q 98 90 90 100"/>
        <path d="M 102 72 Q 114 90 102 108"/>
        <path d="M 114 66 Q 128 90 114 114"/>
      </g>
      <g class="ec-out" fill="none" stroke="#ec4899" stroke-width="3.2" stroke-linecap="round">
        <path d="M 206 76 Q 218 84 206 92 Q 218 100 206 108"/>
        <path d="M 220 66 Q 236 78 220 90 Q 236 102 220 114"/>
      </g>
      <g transform="translate(170 92)">
        <g class="ec-ball">${ball(24)}</g>
      </g>
      <g transform="translate(170 132)">
        <g class="ec-hold">
          <circle r="9" fill="#3b82f6" opacity=".25"/>
          <circle r="4.5" fill="#3b82f6"/>
        </g>
      </g>
      <g transform="translate(232 54)">
        <g class="ec-stars">${star(0, 0, 8, '#ffcb05')}${star(16, 14, 6, '#ec4899')}</g>
      </g>
    </svg>`,

  sleepy_ball: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-sleepy" aria-hidden="true">
      <line x1="20" y1="146" x2="260" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <g class="sl-zzz" fill="#818cf8" font-weight="900">
        <text x="148" y="66" font-size="15">z</text>
        <text x="164" y="50" font-size="19">Z</text>
        <text x="182" y="34" font-size="22">Z</text>
      </g>
      <g class="sl-walk">
        ${kid(0, 96, '#6366f1')}
        <g transform="translate(18 116)">
          <g class="sl-jolt">${ball(12)}</g>
        </g>
      </g>
      <g transform="translate(216 94)">
        <g class="sl-ok">
          <circle r="14" fill="#22c55e" stroke="#1d1d1f" stroke-width="2"/>
          <path d="M-5.5 0 L-1.5 4.5 L6.5-4.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g class="sl-bad">
          <circle r="14" fill="#ef4444" stroke="#1d1d1f" stroke-width="2"/>
          <path d="M-5-5 L5 5 M5-5 L-5 5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
        </g>
      </g>
    </svg>`,

  jump_challenge: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-jump" aria-hidden="true">
      <line x1="24" y1="146" x2="176" y2="146" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/>
      <g transform="translate(100 24)">
        <path d="M0 0 L-9 13 L-3 13 L-3 26 L3 26 L3 13 L9 13 Z" fill="#84cc16" class="jc-arrow"/>
      </g>
      <g transform="translate(100 96)">
        <g class="jc-kid">
          ${kid(0, 0, '#84cc16')}
          <g transform="translate(0 20)">${ball(11)}</g>
        </g>
      </g>
      <g transform="translate(202 36)">
        <rect x="0" y="84" width="38" height="22" rx="8" class="jc-b1" fill="#84cc16" stroke="#1d1d1f" stroke-width="2"/>
        <rect x="0" y="56" width="38" height="22" rx="8" class="jc-b2" fill="#22c55e" stroke="#1d1d1f" stroke-width="2"/>
        <rect x="0" y="28" width="38" height="22" rx="8" class="jc-b3" fill="#eab308" stroke="#1d1d1f" stroke-width="2"/>
        <rect x="0" y="0"  width="38" height="22" rx="8" class="jc-b4" fill="#f97316" stroke="#1d1d1f" stroke-width="2"/>
      </g>
      <g transform="translate(221 20)">
        <g class="jc-stars">${star(-22, 6, 7)}${star(0, -4, 9, '#84cc16')}${star(22, 6, 7)}</g>
      </g>
    </svg>`,

  ball_says: () => `
    <svg viewBox="0 0 280 170" class="gh-svg gh-says" aria-hidden="true">
      <g transform="translate(140 62)">
        <g class="bs-ball">${ball(24)}</g>
      </g>
      <g class="bs-wave" fill="none" stroke="#0ea5e9" stroke-width="3" stroke-linecap="round">
        <path d="M 102 48 Q 92 62 102 76"/>
        <path d="M 178 48 Q 188 62 178 76"/>
      </g>
      <g font-size="18" text-anchor="middle">
        <g transform="translate(46 132)"><g class="bs-a1"><rect x="-24" y="-20" width="48" height="40" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/><text x="0" y="6">⚡</text></g></g>
        <g transform="translate(109 132)"><g class="bs-a2"><rect x="-24" y="-20" width="48" height="40" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/><text x="0" y="6">🔄</text></g></g>
        <g transform="translate(172 132)"><g class="bs-a3"><rect x="-24" y="-20" width="48" height="40" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/><text x="0" y="6">🦘</text></g></g>
        <g transform="translate(235 132)"><g class="bs-a4"><rect x="-24" y="-20" width="48" height="40" rx="12" fill="var(--bg)" stroke="var(--line)" stroke-width="2"/><text x="0" y="6">👆</text></g></g>
      </g>
    </svg>`,
};

function fallbackScene() {
  return `<svg viewBox="0 0 280 170" class="gh-svg gh-default" aria-hidden="true">
    <g transform="translate(140 88)">
      <g class="df-ball">${ball(28)}</g>
    </g>
    <g class="df-stars">${star(92, 54, 7)}${star(190, 58, 8, '#38bdf8')}</g>
  </svg>`;
}

let dialog = null;
let onPlayCb = null;

function ensureDialog() {
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.className = 'help-dialog';
  dialog.innerHTML = `
    <div class="help-head">
      <h2 class="help-title"></h2>
      <button type="button" class="help-x icon-btn"></button>
    </div>
    <div class="help-stage"></div>
    <p class="help-desc"></p>
    <div class="help-foot">
      <button type="button" class="help-ok"></button>
      <button type="button" class="primary help-play" hidden></button>
    </div>`;
  const close = () => dialog.close();
  dialog.querySelector('.help-x').addEventListener('click', close);
  dialog.querySelector('.help-ok').addEventListener('click', close);
  dialog.querySelector('.help-play').addEventListener('click', () => {
    const fn = onPlayCb;
    close();
    fn?.();
  });
  // Tapping the dark backdrop closes the dialog
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  document.body.appendChild(dialog);
  return dialog;
}

/** Shows the animated guide and text explanation for a game. */
export function openGameHelp(game, name, desc, onPlay = null) {
  const d = ensureDialog();
  onPlayCb = onPlay;
  d.style.setProperty('--game-color', game.color || 'var(--red)');
  d.querySelector('.help-title').textContent = name;
  const x = d.querySelector('.help-x');
  x.textContent = '✕';
  x.setAttribute('aria-label', t('who.close'));
  x.title = t('who.close');
  d.querySelector('.help-ok').textContent = t('who.close');
  const playBtn = d.querySelector('.help-play');
  playBtn.textContent = '▶ ' + t('game.play');
  playBtn.hidden = !onPlay;
  d.querySelector('.help-desc').textContent = desc;
  const scene = SCENES[game.id] || fallbackScene;
  d.querySelector('.help-stage').innerHTML = scene();
  if (!d.open) d.showModal();
}
