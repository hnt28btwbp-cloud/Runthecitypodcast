// Sellos de ciudad (SVG) y bola del mundo para el pasaporte.
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
export const stampDate = (iso) => { const d = new Date(iso); return `${d.getDate()} ${MESES[d.getMonth()]} ${d.getFullYear()}`; };

// Monumentos: cada dibujo ocupa más o menos el cuadro 50..150 de un lienzo de 200x200
const ICONS = {
  castillo: (c, p) => `<g fill="${c}" stroke="${c}">
    <rect x="56" y="104" width="88" height="40" stroke="none"/><rect x="52" y="80" width="24" height="64" stroke="none"/>
    <rect x="124" y="80" width="24" height="64" stroke="none"/><rect x="82" y="66" width="36" height="78" stroke="none"/>
    <line x1="52" y1="76" x2="76" y2="76" stroke-width="7" stroke-dasharray="5 4"/><line x1="124" y1="76" x2="148" y2="76" stroke-width="7" stroke-dasharray="5 4"/>
    <line x1="82" y1="62" x2="118" y2="62" stroke-width="7" stroke-dasharray="6 4"/><line x1="76" y1="100" x2="124" y2="100" stroke-width="6" stroke-dasharray="5 4"/>
    <rect x="44" y="144" width="112" height="4" stroke="none"/></g>
    <g fill="${p}"><path d="M92 144 v-20 a8 8 0 0 1 16 0 v20z"/><rect x="95" y="80" width="10" height="16" rx="5"/>
    <rect x="62" y="90" width="4" height="14"/><rect x="134" y="90" width="4" height="14"/></g>`,
  faro: (c, p) => `<g fill="${c}"><path d="M88 142 L94 80 H106 L112 142Z"/><rect x="84" y="74" width="32" height="6"/>
    <rect x="91" y="58" width="18" height="16"/><path d="M89 58 L100 46 L111 58Z"/><rect x="80" y="142" width="40" height="5"/></g>
    <g fill="${p}"><path d="M92 100 L108 100 L108.7 108 L91.3 108Z"/><path d="M90.3 118 L109.7 118 L110.5 126 L89.5 126Z"/><rect x="96" y="63" width="8" height="8" rx="4"/></g>
    <path d="M84 62 L70 56 M84 67 L66 67 M116 62 L130 56 M116 67 L134 67" stroke="${c}" stroke-width="3" fill="none" stroke-linecap="round"/>
    <path d="M52 154 q8 -6 16 0 t16 0 t16 0 t16 0 t16 0 t16 0" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`,
  lugar: (c, p) => `<path d="M100 148 C80 120 66 104 66 86 a34 34 0 0 1 68 0 C134 104 120 120 100 148Z" fill="${c}"/><circle cx="100" cy="86" r="13" fill="${p}"/>`,
};

// Sello circular: nombre de la ciudad arriba, monumento abajo, dibujo en el centro y fecha de la primera vez completada.
export function stampSvg({ name, monument, icon = 'lugar', color = '#B5423C', date, uid = 's', pending = false, paper = '#F3EFE6' }) {
  const ink = pending ? '#9AA0B4' : color, up = esc(name.toUpperCase()), low = esc((monument || '').toUpperCase());
  const topSize = Math.max(11, Math.min(20, 190 / (up.length * 0.62 + 1))), lowSize = Math.max(8, Math.min(12, 170 / (low.length * 0.62 + 1)));
  const draw = (ICONS[icon] || ICONS.lugar)(ink, paper);
  return `<svg class="stamp" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Sello de ${esc(name)}">
  <defs><path id="t${uid}" d="M 34,100 a 66,66 0 1,1 132,0"/><path id="b${uid}" d="M 20,100 a 80,80 0 0,0 160,0"/>
  <filter id="r${uid}" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" seed="4" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.8"/></filter></defs>
  <g transform="rotate(${pending ? 0 : -8} 100 100)" ${pending ? '' : `filter="url(#r${uid})"`} opacity="${pending ? 0.8 : 0.92}">
    <circle cx="100" cy="100" r="95" fill="none" stroke="${ink}" stroke-width="5" ${pending ? 'stroke-dasharray="6 6"' : ''}/>
    <circle cx="100" cy="100" r="86" fill="none" stroke="${ink}" stroke-width="1.5"/>
    <circle cx="100" cy="100" r="62" fill="none" stroke="${ink}" stroke-width="1.5"/>
    <text font-family="'Barlow Condensed','Arial Narrow',Impact,sans-serif" font-weight="800" font-size="${topSize.toFixed(1)}" letter-spacing="2" fill="${ink}" text-anchor="middle"><textPath href="#t${uid}" startOffset="50%">${up}</textPath></text>
    <text font-family="'Barlow Condensed','Arial Narrow',sans-serif" font-weight="800" font-size="${lowSize.toFixed(1)}" letter-spacing="1.5" fill="${ink}" text-anchor="middle"><textPath href="#b${uid}" startOffset="50%">${low}</textPath></text>
    <text x="21" y="104" font-size="11" fill="${ink}" text-anchor="middle">★</text><text x="179" y="104" font-size="11" fill="${ink}" text-anchor="middle">★</text>
    <g transform="translate(100 95) scale(.72) translate(-100 -100)">${draw}</g>
    ${pending ? '' : `<text x="100" y="150" font-family="'Barlow Condensed','Arial Narrow',sans-serif" font-weight="800" font-size="10.5" letter-spacing="1" fill="${ink}" text-anchor="middle">${esc(date || '')}</text>`}
  </g></svg>`;
}

// Bola del mundo dorada de la portada
export const globeSvg = (gold = '#E3B04B') => `<svg class="globe" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <g fill="none" stroke="${gold}" stroke-width="3" stroke-linecap="round">
    <circle cx="100" cy="100" r="62"/><ellipse cx="100" cy="100" rx="27" ry="62"/><ellipse cx="100" cy="100" rx="50" ry="62"/>
    <path d="M100 38 V162 M44 76 H156 M38 100 H162 M44 124 H156"/>
    <ellipse cx="100" cy="100" rx="88" ry="30" transform="rotate(-24 100 100)" stroke-width="2" stroke-dasharray="3 7"/>
  </g><circle cx="168" cy="73" r="6" fill="${gold}"/></svg>`;
