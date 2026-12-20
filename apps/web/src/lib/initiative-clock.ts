import { STORAGE_KEYS, storage } from "@/lib/storage";
export const initiativeClock = {
  read: () => storage.get(STORAGE_KEYS.initiativeClock),
  write: (id: string) => storage.set(STORAGE_KEYS.initiativeClock, id),
};
