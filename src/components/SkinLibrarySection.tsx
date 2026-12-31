import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Loader2,
  Search,
} from 'lucide-react';
import type {
  CustomOrdrSkinInfo,
  OsuDroidSkinCatalogItem,
  SkinAssets,
  SkinLibraryItem,
  StoredSkinMeta,
} from '../types/osu';
import {
  fetchOsuDroidSkinIndex,
  fetchSkinLibrary,
  lookupCustomOrdrSkin,
} from '../engine/skinManager';

interface SkinLibrarySectionProps {
  activeSkin: SkinAssets;
  storedSkins: StoredSkinMeta[];
  isLoadingSkin: boolean;
  downloadingSkinSlug: string | null;
  onDownloadLibrarySkin: (item: SkinLibraryItem) => void;
  onSelectStoredSkin: (id: string) => void;
}

function formatUses(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export const SkinLibrarySection = memo(function SkinLibrarySection(props: SkinLibrarySectionProps) {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [sort, setSort] = useState<'popular' | 'name' | 'newest'>('popular');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [items, setItems] = useState<SkinLibraryItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set());

  // Custom o!rdr ID lookup
  const [showCustomLookup, setShowCustomLookup] = useState(false);
  const [customId, setCustomId] = useState('');
  const [customResult, setCustomResult] = useState<CustomOrdrSkinInfo | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [isLookingCustom, setIsLookingCustom] = useState(false);

  // osudroid/Skin-Website community index
  const [showDroidIndex, setShowDroidIndex] = useState(false);
  const [droidItems, setDroidItems] = useState<OsuDroidSkinCatalogItem[]>([]);
  const [droidError, setDroidError] = useState<string | null>(null);
  const [isLoadingDroid, setIsLoadingDroid] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const loadLibrary = useCallback(
    async (qVal: string, sortVal: 'popular' | 'name' | 'newest', pageVal: number) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetchSkinLibrary({
          q: qVal,
          sort: sortVal,
          page: pageVal,
          pageSize: 10,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        setItems(res.items);
        setPage(res.page);
        setTotalPages(res.totalPages);
        setTotal(res.total);
        setCatalogTotal(res.catalogTotal);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load the skin catalog.');
      } finally {
        if (abortRef.current === ctrl) {
          abortRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadLibrary(appliedQuery, sort, page);
    return () => {
      abortRef.current?.abort();
    };
  }, [appliedQuery, sort, page, loadLibrary]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedQuery(query.trim());
  };

  const handleLookupCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customId.trim();
    if (!/^\d{1,9}$/.test(trimmed)) {
      setCustomError('Enter a numeric o!rdr skin ID.');
      setCustomResult(null);
      return;
    }
    setIsLookingCustom(true);
    setCustomError(null);
    setCustomResult(null);
    try {
      const info = await lookupCustomOrdrSkin(trimmed);
      setCustomResult(info);
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setIsLookingCustom(false);
    }
  };

  const handleToggleDroidIndex = async () => {
    const next = !showDroidIndex;
    setShowDroidIndex(next);
    if (next && droidItems.length === 0 && !isLoadingDroid) {
      setIsLoadingDroid(true);
      setDroidError(null);
      try {
        const list = await fetchOsuDroidSkinIndex();
        setDroidItems(list);
      } catch (err) {
        setDroidError(err instanceof Error ? err.message : 'Failed to load the index.');
      } finally {
        setIsLoadingDroid(false);
      }
    }
  };

  return (
    <div className="pt-4 border-t border-[#241B21] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-semibold text-[#FAF4F7]">o!rdr API catalog</div>
        {catalogTotal > 0 && (
          <div className="text-[11px] font-mono tabular-nums text-[#9A8590]">
            {appliedQuery ? `${total} / ${catalogTotal}` : `${catalogTotal} skins`}
          </div>
        )}
      </div>

      <form onSubmit={handleSearchSubmit} className="flex gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[#9A8590] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="WhiteCat, Rafis, BTMC, mapper..."
            className="w-full h-8 pl-8 pr-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs text-[#FAF4F7] placeholder:text-[#9A8590] focus:outline-none focus:border-[#F4A9C4]"
          />
        </div>
        <button
          type="submit"
          className="h-8 px-3 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#F4A9C4] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Find
        </button>
      </form>

      <div className="flex items-center justify-between gap-2">
        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as 'popular' | 'name' | 'newest');
            setPage(1);
          }}
          aria-label="Sort skins"
          className="h-7 px-2 rounded-md bg-[#000000] border border-[#241B21] text-[11px] text-[#B6A3AD] focus:outline-none focus:border-[#F4A9C4]"
        >
          <option value="popular">Most popular</option>
          <option value="name">By name (A–Z)</option>
          <option value="newest">Newest first</option>
        </select>

        {totalPages > 1 && (
          <div className="flex items-center gap-1 text-[11px] font-mono tabular-nums text-[#9A8590]">
            <button
              type="button"
              disabled={page <= 1 || isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
              className="p-1 rounded bg-[#000000] border border-[#241B21] text-[#B6A3AD] hover:text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5">
              {page}/{totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || isLoading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="Next page"
              className="p-1 rounded bg-[#000000] border border-[#241B21] text-[#B6A3AD] hover:text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 p-2.5 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-[11px] text-[#F9C7D1]">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#F28B9E]" />
          <span>{error}</span>
        </div>
      )}

      {isLoading && items.length === 0 && (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-14 rounded-md bg-[#000000] border border-[#241B21] animate-pulse" />
          ))}
        </div>
      )}

      {!isLoading && items.length === 0 && !error && (
        <div className="py-4 text-center text-xs text-[#9A8590]">Nothing found.</div>
      )}

      <div className="space-y-1.5">
        {items.map((item) => {
          const cached = props.storedSkins.find(
            (s) => s.slug === item.slug || s.id === `ordr-${item.slug}`,
          );
          const isActive =
            props.activeSkin.id === `ordr-${item.slug}` ||
            (cached !== undefined && props.activeSkin.id === cached.id);
          const isDownloadingThis = props.downloadingSkinSlug === item.slug;
          const thumbBroken = brokenThumbs.has(item.slug);

          return (
            <button
              key={item.slug}
              type="button"
              disabled={props.isLoadingSkin}
              onClick={() => {
                if (cached) props.onSelectStoredSkin(cached.id);
                else props.onDownloadLibrarySkin(item);
              }}
              className={`w-full text-left group rounded-md overflow-hidden border transition-colors cursor-pointer disabled:opacity-65 flex items-stretch h-14 ${
                isActive
                  ? 'bg-[#1C1217] border-[#F4A9C4]/70'
                  : 'bg-[#000000] border-[#241B21] hover:border-[#F4A9C4]/45'
              }`}
            >
              <div className="w-[74px] shrink-0 bg-[#120E12] relative overflow-hidden">
                {!thumbBroken && (
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setBrokenThumbs((prev) => {
                        const next = new Set(prev);
                        next.add(item.slug);
                        return next;
                      })
                    }
                    className="w-full h-full object-cover opacity-85 group-hover:opacity-100 transition-opacity"
                  />
                )}
                {thumbBroken && (
                  <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-[#9A8590]">
                    .osk
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0 px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#FAF4F7] truncate">{item.name}</div>
                  <div className="text-[10px] text-[#9A8590] truncate mt-0.5 font-mono tabular-nums">
                    {item.author} · {formatUses(item.timesUsed)}
                  </div>
                </div>
                <div className="shrink-0">
                  {isDownloadingThis ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#F4A9C4]" />
                  ) : isActive ? (
                    <Check className="w-4 h-4 text-[#F4A9C4]" />
                  ) : cached ? (
                    <span className="text-[10px] font-mono text-[#9EE2BD]">cached</span>
                  ) : (
                    <Download className="w-3.5 h-3.5 text-[#B6A3AD] group-hover:text-[#F4A9C4]" />
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Expandable: custom o!rdr skin ID parser */}
      <div className="pt-2 border-t border-[#241B21]/70">
        <button
          type="button"
          onClick={() => setShowCustomLookup((v) => !v)}
          className="w-full flex items-center justify-between text-[11px] text-[#B6A3AD] hover:text-[#FAF4F7] cursor-pointer py-1"
        >
          <span>Custom skin lookup by o!rdr ID</span>
          {showCustomLookup ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {showCustomLookup && (
          <div className="mt-2 space-y-2">
            <form onSubmit={handleLookupCustom} className="flex gap-1.5">
              <input
                type="text"
                inputMode="numeric"
                value={customId}
                onChange={(e) => setCustomId(e.target.value)}
                placeholder="Skin ID (e.g. 1)"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] placeholder:text-[#9A8590] placeholder:font-sans focus:outline-none focus:border-[#F4A9C4]"
              />
              <button
                type="submit"
                disabled={isLookingCustom}
                className="h-8 px-2.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[11px] text-[#F4A9C4] disabled:opacity-50 cursor-pointer"
              >
                {isLookingCustom ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Find'}
              </button>
            </form>
            {customError && <div className="text-[11px] text-[#F28B9E]">{customError}</div>}
            {customResult && (
              <div className="p-2.5 rounded-md bg-[#000000] border border-[#241B21] text-[11px] space-y-1">
                {customResult.found && !customResult.removed ? (
                  <>
                    <div className="font-medium text-[#FAF4F7]">{customResult.skinName || 'Skin found'}</div>
                    <div className="text-[#9A8590]">Author: {customResult.skinAuthor || '-'}</div>
                    {customResult.downloadLink && (
                      <a
                        href={customResult.downloadLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#F4A9C4] hover:text-[#F9C1D5] pt-0.5"
                      >
                        <span>Download .osk</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </>
                ) : (
                  <div className="text-[#9A8590]">
                    {customResult.removed ? 'Skin removed from the o!rdr database.' : 'No skin with that ID.'}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Expandable: osudroid/Skin-Website community JSON index */}
      <div className="pt-1 border-t border-[#241B21]/70">
        <button
          type="button"
          onClick={() => void handleToggleDroidIndex()}
          className="w-full flex items-center justify-between text-[11px] text-[#B6A3AD] hover:text-[#FAF4F7] cursor-pointer py-1"
        >
          <span>osudroid/Skin-Website index</span>
          {showDroidIndex ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {showDroidIndex && (
          <div className="mt-2 space-y-1.5">
            {isLoadingDroid && (
              <div className="flex items-center gap-2 text-[11px] text-[#9A8590] py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F4A9C4]" />
                <span>Loading the GitHub JSON index…</span>
              </div>
            )}
            {droidError && <div className="text-[11px] text-[#F28B9E]">{droidError}</div>}
            {!isLoadingDroid &&
              droidItems.map((entry) => (
                <a
                  key={entry.jsonName}
                  href={entry.downloadLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#000000] hover:bg-[#140D12] border border-[#241B21] hover:border-[#F4A9C4]/45 text-[11px] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-[#FAF4F7] font-medium truncate">{entry.name}</div>
                    <div className="text-[10px] font-mono text-[#9A8590]">
                      v{entry.version}
                      {entry.lastUpdated ? ` · ${entry.lastUpdated}` : ''}
                    </div>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-[#B6A3AD] shrink-0" />
                </a>
              ))}
          </div>
        )}
      </div>

      <p className="text-[10px] leading-relaxed text-[#7E6C76]">
        The library uses the public o!rdr API (452 skins with direct .osk files). skins.osuck.net and
        osuskins.net have no open download API; import their .osk files with the button above.
      </p>
    </div>
  );
});
