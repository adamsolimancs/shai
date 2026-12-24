import type { Page } from '@playwright/test';

// Every visible piece of text that misses WCAG AA against what is painted behind it.
export function lowContrastText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
    // The canvas turns any CSS color, including color-mix(), into plain RGBA.
    const parse = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    type Color = ReturnType<typeof parse>;
    const over = (top: Color, base: Color): Color => {
      const mix = (key: 'r' | 'g' | 'b') => top[key] * top.a + base[key] * (1 - top.a);
      return { r: mix('r'), g: mix('g'), b: mix('b'), a: 1 };
    };
    const luminance = (color: Color) => {
      const [r, g, b] = [color.r, color.g, color.b].map(value => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const failures = new Set<string>();
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      const text = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent?.trim()).join(' ').trim();
      const box = element.getBoundingClientRect();
      if (!text || box.width <= 1 || !element.checkVisibility({ visibilityProperty: true }) || element.matches('script, style, option, :disabled')) continue;
      const layers: Color[] = [];
      let opacity = 1;
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        opacity *= Number(style.opacity);
        const color = parse(style.backgroundColor);
        if (color.a > 0) layers.push(color);
        if (color.a === 1) break;
      }
      const background = layers.reduceRight((base, top) => over(top, base), { r: 255, g: 255, b: 255, a: 1 });
      const style = getComputedStyle(element);
      const ink = parse(style.color);
      const [light, dark] = [luminance(over({ ...ink, a: ink.a * opacity }, background)), luminance(background)].sort((a, b) => b - a);
      const ratio = (light + 0.05) / (dark + 0.05);
      const size = parseFloat(style.fontSize);
      const needed = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < needed) failures.add(`${ratio.toFixed(2)} "${text.slice(0, 40)}"`);
    }
    return [...failures];
  });
}
