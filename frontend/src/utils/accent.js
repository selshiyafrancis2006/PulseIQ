// The owner can pick any accent colour, so text colours are worked out from it
// to stay readable.
const DEFAULT_ACCENT = '#10b981';
const PAGE_BACKGROUND = [11, 11, 11];

const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

export function accentColours(value) {
  const accent = /^#[0-9a-f]{6}$/i.test(value || '') ? value : DEFAULT_ACCENT;
  const rgb = toRgb(accent);

  // Lightened until it can be read as a link on the dark page.
  let link = rgb;
  while (contrast(link, PAGE_BACKGROUND) < 4.5) {
    link = link.map((channel) => Math.min(255, channel + 16));
  }

  return {
    accent,
    link: `rgb(${link.join(', ')})`,
    onAccent: contrast(rgb, [0, 0, 0]) >= contrast(rgb, [255, 255, 255]) ? '#000000' : '#ffffff',
  };
}
