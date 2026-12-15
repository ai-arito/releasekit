export const PAGE_SIZE = 50;

export type ListPage<T> = {
  items: T[];
  total: number;
};
