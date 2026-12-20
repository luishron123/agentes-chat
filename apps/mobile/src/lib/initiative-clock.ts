import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
export const initiativeClock = {
  read: () => readValueSync(STORED.initiativeClock),
  write: (id: string) => writeValueSync(STORED.initiativeClock, id),
};
