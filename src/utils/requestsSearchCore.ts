import type { ServiceRequest, StudentData } from '../types/index.ts';
import {
  mergeAndDeduplicateRequests,
  matchesStatusAndDateFilter,
  sortRequestsByPriorityAndDate,
  type RequestStatusFilter
} from './requestsPaginationCore.ts';
import { requestSearchKeyword, toAsciiDigits } from '../modules/requestSearch/searchKeywords.ts';

export type DbFetchBatchFn = (serviceId: string, maxLimit: number) => Promise<ServiceRequest[]>;
export type DbFetchFilteredBatchFn = (params: {
  serviceId: string;
  statusFilter: RequestStatusFilter;
  dateFrom?: string;
  dateTo?: string;
  maxLimit: number;
}) => Promise<ServiceRequest[]>;
export type DbGetDocFn = (serviceId: string, docId: string) => Promise<ServiceRequest | null>;

export type DbFetchByKeywordFn = (params: {
  serviceId: string;
  keyword: string;
  statusFilter: RequestStatusFilter;
  dateFrom?: string;
  dateTo?: string;
  maxLimit: number;
}) => Promise<ServiceRequest[]>;
/** The services whose requests all carry their search words. */
export type DbSearchReadyFn = () => Promise<ReadonlySet<string>>;

/** The most requests one search reads: from the open service, and from each one when searching them all. */
export const KEYWORD_SEARCH_LIMIT = 50;
export const KEYWORD_SEARCH_LIMIT_PER_SERVICE = 10;

let activeFetchBatch: DbFetchBatchFn = async () => [];
let activeFetchByKeyword: DbFetchByKeywordFn | null = null;
let activeSearchReady: DbSearchReadyFn = async () => new Set();
let activeFetchFilteredBatch: DbFetchFilteredBatchFn | null = null;
let activeGetDoc: DbGetDocFn = async () => null;

export const setDbFetchers = (
  fetchBatch?: DbFetchBatchFn,
  getDocFn?: DbGetDocFn,
  fetchFilteredBatch?: DbFetchFilteredBatchFn
): void => {
  if (fetchBatch) {
    activeFetchBatch = fetchBatch;
    // Reset custom filtered fetcher when tests override fetchBatch without passing fetchFilteredBatch
    activeFetchFilteredBatch = fetchFilteredBatch ?? null;
  } else if (fetchFilteredBatch) {
    activeFetchFilteredBatch = fetchFilteredBatch;
  }
  if (getDocFn) activeGetDoc = getDocFn;
};

export const setKeywordFetcher = (fetchByKeyword: DbFetchByKeywordFn | null, searchReady?: DbSearchReadyFn): void => {
  activeFetchByKeyword = fetchByKeyword;
  activeSearchReady = searchReady ?? (async () => new Set());
};

interface KeywordResult {
  docs: ServiceRequest[];
  maxLimit: number;
  /** The database had no more matches than these, so a longer word can be looked for among them. */
  complete: boolean;
}

/** Results per service and filter, then per searched word. */
const keywordCache = new Map<string, Map<string, KeywordResult>>();
const serviceCache = new Map<string, ServiceRequest[]>();
const allServicesQueryCache = new Map<string, ServiceRequest[]>();

const buildServiceCacheKey = (
  serviceId: string,
  statusFilter: RequestStatusFilter = 'all',
  dateFrom?: string,
  dateTo?: string
): string => `${serviceId}__${statusFilter}__${dateFrom || ''}__${dateTo || ''}`;

export const normalizeArabic = (text: string): string => {
  if (!text) return '';
  return text.toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[ىي]/g, 'ي')
    .replace(/\s+/g, ' ').trim();
};

export const normalizePhone = (phone: string): string => {
  if (!phone) return '';
  let cleaned = phone.replace(/[^\d+]/g, '');
  if (cleaned.startsWith('+20')) cleaned = '0' + cleaned.slice(3);
  else if (cleaned.startsWith('0020')) cleaned = '0' + cleaned.slice(4);
  else if (cleaned.startsWith('20') && cleaned.length >= 11) cleaned = '0' + cleaned.slice(2);
  return cleaned.replace(/\D/g, '');
};

export const matchesRequest = (req: ServiceRequest, queryStr: string, student?: StudentData): boolean => {
  if (!queryStr || queryStr.trim().length === 0) return true;
  const normQ = normalizeArabic(queryStr);
  const normPQ = normalizePhone(toAsciiDigits(queryStr));
  const rawQ = toAsciiDigits(queryStr).toLowerCase().trim();

  if (req.id?.toLowerCase().includes(rawQ) || req.studentId?.toLowerCase().includes(rawQ)) return true;

  const nameAr = normalizeArabic(req.data?.full_name_arabic || req.data?.full_name || req.data?.name || req.data?.studentName || req.data?.clientName || student?.fullNameArabic || '');
  if (normQ && nameAr.includes(normQ)) return true;

  const nameEn = (req.data?.full_name_english || student?.vehicleNameEnglish || (student as any)?.fullNameEnglish || '').toLowerCase();
  if (rawQ && (nameEn.includes(rawQ) || normalizeArabic(nameEn).includes(normQ))) return true;

  const natId = toAsciiDigits(String(req.data?.national_id || student?.nationalID || ''));
  if (rawQ && natId.includes(rawQ)) return true;

  const phoneVal = toAsciiDigits(String(req.data?.whatsapp_number || req.data?.phone_whatsapp || req.data?.phone || req.data?.phoneNumber || student?.whatsappNumber || (student as any)?.phoneNumber || ''));
  if (normPQ && normalizePhone(phoneVal).includes(normPQ)) return true;

  const email = String(req.data?.email || student?.email || '').toLowerCase();
  if (rawQ && email.includes(rawQ)) return true;

  return req.serviceId === rawQ;
};

export const filterRequests = (
  requests: ServiceRequest[],
  queryStr: string,
  students?: Record<string, StudentData>,
  statusFilter: RequestStatusFilter = 'all',
  dateFrom?: string,
  dateTo?: string
): ServiceRequest[] => {
  const preFiltered =
    statusFilter !== 'all' || dateFrom || dateTo
      ? requests.filter((r) => matchesStatusAndDateFilter(r, statusFilter, dateFrom, dateTo))
      : requests;
  if (!queryStr || queryStr.trim().length === 0) {
    return sortRequestsByPriorityAndDate(preFiltered, statusFilter);
  }
  const matched = preFiltered.filter((r) => matchesRequest(r, queryStr, students?.[r.studentId]));
  return sortRequestsByPriorityAndDate(matched, statusFilter);
};

export interface SearchRequestsParams {
  serviceId: string | null;
  query: string;
  loadedRequests: ServiceRequest[];
  students?: Record<string, StudentData>;
  hasMore?: boolean;
  statusFilter?: RequestStatusFilter;
  dateFrom?: string;
  dateTo?: string;
}

const fetchServicePoolForSearch = async (
  serviceId: string,
  statusFilter: RequestStatusFilter,
  dateFrom: string | undefined,
  dateTo: string | undefined,
  maxLimit: number
): Promise<ServiceRequest[]> => {
  if (activeFetchFilteredBatch) {
    return activeFetchFilteredBatch({ serviceId, statusFilter, dateFrom, dateTo, maxLimit });
  }
  const raw = await activeFetchBatch(serviceId, maxLimit);
  return raw.filter((r) => matchesStatusAndDateFilter(r, statusFilter, dateFrom, dateTo));
};

const findKeywordResult = (cacheKey: string, keyword: string, maxLimit: number): KeywordResult | undefined => {
  const byWord = keywordCache.get(cacheKey);
  const exact = byWord?.get(keyword);
  if (exact && (exact.complete || exact.maxLimit >= maxLimit)) return exact;
  // Typing more of a word only narrows a complete answer, so it needs no new read.
  for (const [word, result] of byWord ?? []) {
    if (result.complete && keyword.startsWith(word)) return result;
  }
  return undefined;
};

const searchServiceByKeyword = async (
  serviceId: string,
  keyword: string,
  statusFilter: RequestStatusFilter,
  dateFrom: string | undefined,
  dateTo: string | undefined,
  maxLimit: number
): Promise<ServiceRequest[]> => {
  const cacheKey = buildServiceCacheKey(serviceId, statusFilter, dateFrom, dateTo);
  const cached = findKeywordResult(cacheKey, keyword, maxLimit);
  if (cached) return cached.docs;
  const docs = await activeFetchByKeyword!({ serviceId, keyword, statusFilter, dateFrom, dateTo, maxLimit });
  const byWord = keywordCache.get(cacheKey) ?? new Map<string, KeywordResult>();
  byWord.set(keyword, { docs, maxLimit, complete: docs.length < maxLimit });
  keywordCache.set(cacheKey, byWord);
  return docs;
};

/** True when the last search of this word stopped at its limit, so older matches may be missing. */
export const isSearchCapped = ({
  serviceId,
  query,
  statusFilter = 'all',
  dateFrom,
  dateTo
}: Pick<SearchRequestsParams, 'serviceId' | 'query' | 'statusFilter' | 'dateFrom' | 'dateTo'>): boolean => {
  const keyword = requestSearchKeyword(query);
  const services = serviceId && serviceId !== 'all' ? [serviceId] : ALL_ACTIVE_SERVICE_IDS;
  return services.some((sid) => {
    const key = buildServiceCacheKey(sid, statusFilter, dateFrom, dateTo);
    const result = findKeywordResult(key, keyword, 1);
    return Boolean(result && !result.complete);
  });
};

const ALL_ACTIVE_SERVICE_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];

export const searchRequests = async ({
  serviceId,
  query: queryStr,
  loadedRequests,
  students,
  hasMore = false,
  statusFilter = 'all',
  dateFrom,
  dateTo
}: SearchRequestsParams): Promise<ServiceRequest[]> => {
  const qTrim = queryStr.trim();
  if (qTrim.length < 2) {
    return filterRequests(loadedRequests, qTrim, students, statusFilter, dateFrom, dateTo);
  }

  if (!hasMore && loadedRequests.length > 0 && serviceId && serviceId !== 'all') {
    return filterRequests(loadedRequests, qTrim, students, statusFilter, dateFrom, dateTo);
  }

  const readyServices: ReadonlySet<string> = activeFetchByKeyword ? await activeSearchReady() : new Set();
  const keyword = requestSearchKeyword(qTrim);

  if (serviceId && serviceId !== 'all' && readyServices.has(serviceId)) {
    const found = keyword
      ? await searchServiceByKeyword(serviceId, keyword, statusFilter, dateFrom, dateTo, KEYWORD_SEARCH_LIMIT)
      : [];
    let byId: ServiceRequest | null = null;
    if (found.length === 0 && /^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{12,60}$/.test(qTrim)) {
      try { byId = await activeGetDoc(serviceId, qTrim); } catch (_) {}
    }
    return filterRequests(
      mergeAndDeduplicateRequests(loadedRequests, byId ? [byId, ...found] : found),
      qTrim, students, statusFilter, dateFrom, dateTo
    );
  }

  if (serviceId && serviceId !== 'all') {
    const cacheKey = buildServiceCacheKey(serviceId, statusFilter, dateFrom, dateTo);
    if (serviceCache.has(cacheKey)) {
      return filterRequests(serviceCache.get(cacheKey)!, qTrim, students, statusFilter, dateFrom, dateTo);
    }
    let idDocReq: ServiceRequest | null = null;
    if (/^[a-zA-Z0-9_-]{12,40}$/.test(qTrim)) {
      try { idDocReq = await activeGetDoc(serviceId, qTrim); } catch (_) {}
    }
    const fetched = await fetchServicePoolForSearch(serviceId, statusFilter, dateFrom, dateTo, 2500);
    if (
      idDocReq &&
      matchesStatusAndDateFilter(idDocReq, statusFilter, dateFrom, dateTo) &&
      !fetched.some((r) => r.id === idDocReq!.id)
    ) {
      fetched.unshift(idDocReq);
    }
    const scopedLoaded = loadedRequests.filter((r) =>
      matchesStatusAndDateFilter(r, statusFilter, dateFrom, dateTo)
    );
    const combined = sortRequestsByPriorityAndDate(
      mergeAndDeduplicateRequests(scopedLoaded, fetched),
      statusFilter
    );
    serviceCache.set(cacheKey, combined);
    return filterRequests(combined, qTrim, students, statusFilter, dateFrom, dateTo);
  }

  const normKey = `${normalizeArabic(qTrim)}__${statusFilter}__${dateFrom || ''}__${dateTo || ''}`;
  if (allServicesQueryCache.has(normKey)) return allServicesQueryCache.get(normKey)!;

  const allResults: ServiceRequest[] = [];
  const uncachedServiceIds: string[] = [];

  const keywordServiceIds = keyword ? ALL_ACTIVE_SERVICE_IDS.filter((sid) => readyServices.has(sid)) : [];
  const keywordResults = await Promise.all(
    keywordServiceIds.map((sid) =>
      searchServiceByKeyword(sid, keyword, statusFilter, dateFrom, dateTo, KEYWORD_SEARCH_LIMIT_PER_SERVICE)
    )
  );
  keywordResults.forEach((docs) =>
    allResults.push(...filterRequests(docs, qTrim, students, statusFilter, dateFrom, dateTo))
  );

  for (const sid of ALL_ACTIVE_SERVICE_IDS) {
    if (readyServices.has(sid)) continue;
    const cacheKey = buildServiceCacheKey(sid, statusFilter, dateFrom, dateTo);
    if (serviceCache.has(cacheKey)) {
      allResults.push(...filterRequests(serviceCache.get(cacheKey)!, qTrim, students, statusFilter, dateFrom, dateTo));
    } else {
      uncachedServiceIds.push(sid);
    }
  }

  if (uncachedServiceIds.length > 0) {
    const batchResults = await Promise.all(
      uncachedServiceIds.map((sid) =>
        fetchServicePoolForSearch(sid, statusFilter, dateFrom, dateTo, 250)
      )
    );
    batchResults.forEach((docs, idx) => {
      const sid = uncachedServiceIds[idx];
      const cacheKey = buildServiceCacheKey(sid, statusFilter, dateFrom, dateTo);
      serviceCache.set(cacheKey, docs);
      allResults.push(...filterRequests(docs, qTrim, students, statusFilter, dateFrom, dateTo));
    });
  }

  const mergedAll = sortRequestsByPriorityAndDate(
    mergeAndDeduplicateRequests(
      filterRequests(loadedRequests, qTrim, students, statusFilter, dateFrom, dateTo),
      allResults
    ),
    statusFilter
  );
  allServicesQueryCache.set(normKey, mergedAll);
  return mergedAll;
};

export const invalidateSearchCache = (serviceId?: string): void => {
  if (serviceId) {
    for (const key of Array.from(serviceCache.keys())) {
      if (key === serviceId || key.startsWith(`${serviceId}__`)) {
        serviceCache.delete(key);
      }
    }
    for (const key of Array.from(keywordCache.keys())) {
      if (key.startsWith(`${serviceId}__`)) keywordCache.delete(key);
    }
  } else {
    serviceCache.clear();
    keywordCache.clear();
  }
  allServicesQueryCache.clear();
};

export const updateSearchCacheItem = (request: ServiceRequest): void => {
  const sid = String(request.serviceId || '');
  if (sid) {
    for (const [key, cached] of serviceCache.entries()) {
      if (key === sid || key.startsWith(`${sid}__`)) {
        const idx = cached.findIndex((r) => r.id === request.id);
        if (idx >= 0) cached[idx] = { ...cached[idx], ...request };
        else cached.unshift(request);
      }
    }
    for (const [key, byWord] of keywordCache.entries()) {
      if (!key.startsWith(`${sid}__`)) continue;
      for (const result of byWord.values()) {
        const idx = result.docs.findIndex((r) => r.id === request.id);
        if (idx >= 0) result.docs[idx] = { ...result.docs[idx], ...request };
        else result.docs.unshift(request);
      }
    }
  }
  allServicesQueryCache.clear();
};

export const removeSearchCacheItem = (requestId: string, serviceId?: string): void => {
  for (const [key, byWord] of keywordCache.entries()) {
    if (serviceId && !key.startsWith(`${serviceId}__`)) continue;
    for (const result of byWord.values()) result.docs = result.docs.filter((r) => r.id !== requestId);
  }
  if (serviceId) {
    for (const [key, list] of serviceCache.entries()) {
      if (key === serviceId || key.startsWith(`${serviceId}__`)) {
        serviceCache.set(key, list.filter((r) => r.id !== requestId));
      }
    }
  } else {
    for (const [key, list] of serviceCache.entries()) {
      serviceCache.set(key, list.filter((r) => r.id !== requestId));
    }
  }
  allServicesQueryCache.clear();
};

export const getSearchSessionCacheSize = (): { services: number; queries: number } => ({
  services: serviceCache.size,
  queries: allServicesQueryCache.size
});
