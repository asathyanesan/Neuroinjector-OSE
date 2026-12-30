import { createLiteratureSearch } from './literatureSearch.js';

self.onmessage = ({ data }) => {
  try {
    const search = createLiteratureSearch(data);
    const broad = search.detectBroadQuery(data.query);
    const result = broad
      ? { broad: { label: broad.label }, subs: search.subregionsFor(broad) }
      : { rows: search.buildRowList(data.query).rows };
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
