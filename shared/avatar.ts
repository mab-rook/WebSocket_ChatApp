const TONES = 6;

// The same name gets the same colour everywhere, on the server and in the browser
export function avatar(name: string) {
  const letter = name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?';
  const hash = [...name].reduce((total, char) => (total * 31 + char.codePointAt(0)!) % 9973, 7);
  return { letter: letter.toUpperCase(), tone: hash % TONES };
}
