// Counted per user and not per socket, or reconnecting would reset it
export function createLimit(limit: number, window: number) {
  const recent = new Map<string, number>();

  return (userId: string) => {
    const count = recent.get(userId) ?? 0;
    if (count >= limit) return false;
    recent.set(userId, count + 1);
    setTimeout(() => {
      const left = recent.get(userId)! - 1;
      if (left) recent.set(userId, left);
      else recent.delete(userId);
    }, window).unref();
    return true;
  };
}
