import { adminFetch } from './api.js';

// react-admin's dataProvider. A1 serves `audit` (tab 13); A5 adds `workspaces` (tab 2,
// list + one) and `people` (tab 3). Read only: the tabs' audited writes go through
// adminFetch POSTs of their own. Later tabs add their resource here (append-only,
// ADMIN-BUILD.md).

/** Resource → its list URL and which filter keys it passes through. */
const LISTS = {
  audit: { path: '/api/admin/audit', filters: [] },
  workspaces: { path: '/api/admin/workspaces', filters: ['internal'] }, // A5
  people: { path: '/api/admin/people', filters: ['q'] }, // A5
};

export function makeDataProvider({ fetchImpl = fetch } = {}) {
  const readOnly = () => Promise.reject(new Error('read only'));
  return {
    async getList(resource, { pagination = { page: 1, perPage: 50 }, filter = {} } = {}) {
      const list = LISTS[resource];
      if (!list) throw new Error(`unknown resource ${resource}`);
      const q = new URLSearchParams({ page: String(pagination.page), perPage: String(pagination.perPage) });
      for (const k of list.filters) if (filter?.[k]) q.set(k, String(filter[k]));
      const { data, total } = await adminFetch(`${list.path}?${q}`, { fetchImpl });
      return { data, total };
    },
    async getOne(resource, { id }) {
      if (resource !== 'workspaces') throw new Error(`unknown resource ${resource}`);
      const { data } = await adminFetch(`/api/admin/workspaces?id=${encodeURIComponent(id)}`, { fetchImpl });
      return { data };
    },
    getMany: readOnly, getManyReference: readOnly,
    create: readOnly, update: readOnly, updateMany: readOnly, delete: readOnly, deleteMany: readOnly,
  };
}
