const DAY = 24 * 60 * 60 * 1000;

const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const isYesterday = (date: Date) => isSameDay(date, new Date(Date.now() - DAY));

const daysAgo = (date: Date) => (Date.now() - date.getTime()) / DAY;

const day = (date: Date, month: 'short' | 'long') => date.toLocaleDateString([], {
  day: 'numeric',
  month,
  ...(daysAgo(date) > 300 && { year: 'numeric' })
});

export const clock = (date: Date) =>
  date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function dayLabel(date: Date) {
  if (isSameDay(date, new Date())) return 'Today';
  return isYesterday(date) ? 'Yesterday' : day(date, 'long');
}

// for the chat list, where there is only space for one of the two
export function shortLabel(date: Date) {
  if (isSameDay(date, new Date())) return clock(date);
  if (isYesterday(date)) return 'Yesterday';
  return daysAgo(date) < 6 ? date.toLocaleDateString([], { weekday: 'short' }) : day(date, 'short');
}
