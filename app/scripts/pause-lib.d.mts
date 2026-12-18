export function checkNote(note: unknown): string;
export const pauseSql: {
  pause: (note: unknown, now: number) => string;
  resume: (now: number) => string;
  status: () => string;
};
