import React, { useState, useEffect, useRef } from 'react';
import { usePlayer } from '../context/PlayerContext';
import { api } from '../services/api';
import {
  Search,
  Terminal,
  X,
  Link2,
  User,
  Bell,
  ShieldCheck,
  Radio,
  FileText,
  Trophy,
  Sparkles,
  Users,
  Music,
  Tv,
  Crown,
  Smartphone,
  Monitor,
  BarChart2,
  ArrowRightLeft,
  Download,
  Settings,
  Globe,
  Podcast,
  Sliders,
  Wrench,
  LayoutGrid,
  ChevronDown,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { IOSInstallGuideModal } from './PWAInstallBanner';
import {
  getSearchConversions,
  SearchConversionCandidate,
} from '../utils/searchConverter';

export const TopNavbar: React.FC = () => {
  const {
    activeView,
    navigateTo,
    searchQuery,
    setSearchQuery,
    addRecentSearch,
    setInspectorOpen,
    setImportModalOpen,
    currentUser,
    setAccountModalOpen,
    stats,
    onlineCount,
    isAdmin,
    setAdminModalOpen,
    openFreemakeModal,
    setNotificationDrawerOpen,
    unreadNotificationCount,
    setTermsModalOpen,
    setQuizModalOpen,
    setMatchModalOpen,
    setCollabModalOpen,
    playerMode,
    setPlayerMode,
    setVideoLayout,
    currentTrack,
    queue,
    playTrack,
    setDspModalOpen,
    setAiPlaylistModalOpen,
    vocalLevel,
    spatialAudio,
    audioQuality,
    setWrappedModalOpen,
    deviceMode,
    setDeviceMode,
    setSettingsModalOpen,
    libraryTab,
    setLibraryTab,
  } = usePlayer();

  const isPC = deviceMode === 'pc';
  const isMobile = !isPC;

  const [localInput, setLocalInput] = useState(searchQuery);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [conversions, setConversions] = useState<SearchConversionCandidate[]>([]);
  const [isSuggestOpen, setIsSuggestOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const { isInstalled, isInstallable, install } = usePWAInstall();
  const [showPwaModal, setShowPwaModal] = useState<boolean>(false);

  const handlePwaClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowPwaModal(true);
    }
  };

  // Sync when search query changes externally
  useEffect(() => {
    setLocalInput(searchQuery);
  }, [searchQuery]);

  // Fetch InnerTube suggestions + live conversions on debounced keystrokes
  useEffect(() => {
    const trimmed = localInput.trim();
    if (!trimmed) {
      setSuggestions([]);
      setConversions([]);
      return;
    }
    setConversions(getSearchConversions(trimmed));
    const timer = setTimeout(async () => {
      try {
        const res = await api.getSuggestionsWithConversions(trimmed);
        setSuggestions((res.suggestions || []).slice(0, 6));
        if (res.conversions && res.conversions.length > 0) {
          setConversions(res.conversions);
        }
      } catch {
        setSuggestions([]);
      }
    }, 180);

    return () => clearTimeout(timer);
  }, [localInput]);

  // Close suggestions & tools menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setIsSuggestOpen(false);
      }
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const query = localInput.trim();
    if (!query) return;

    // Auto-detect Spotify & YouTube playlist/track URLs
    if (
      query.includes('spotify.com') ||
      query.includes('spotify.link') ||
      query.startsWith('spotify:') ||
      (query.includes('youtube.com') && query.includes('list=')) ||
      (query.includes('youtu.be') && query.includes('list='))
    ) {
      setImportModalOpen(true);
      setIsSuggestOpen(false);
      return;
    }

    setSearchQuery(query);
    addRecentSearch(query);
    api.recordSearchTelemetry(query);
    setIsSuggestOpen(false);
    navigateTo('search');
  };

  const handleSelectSuggestion = (item: string) => {
    setLocalInput(item);
    setSearchQuery(item);
    addRecentSearch(item);
    api.recordSearchTelemetry(item);
    setIsSuggestOpen(false);
    navigateTo('search');
  };

  if (isMobile) {
    return (
      <header className="sticky top-0 z-40 bg-[#070708]/95 backdrop-blur-md border-b border-neutral-800/80 px-3 py-2.5 flex items-center justify-between gap-2 max-w-full overflow-x-clip">
        <div className="w-full mx-auto flex items-center justify-between gap-2 max-w-lg">
          {/* Zone 1: Wordmark & Mode Switch */}
          <div className="flex items-center gap-1.5 shrink-0 min-w-0">
            <button
              type="button"
              onClick={() => navigateTo('home')}
              className="flex items-center gap-2 text-left group whitespace-nowrap shrink-0 focus:outline-none cursor-pointer"
            >
              <div className="w-8 h-8 rounded-full bg-black ring-1 ring-white/15 flex items-center justify-center shadow-lg shadow-red-600/30 group-hover:scale-105 transition-transform overflow-hidden">
                <svg viewBox="0 0 64 64" className="w-7 h-7" aria-hidden="true">
                  <circle cx="32" cy="32" r="28" fill="#EF1D36" />
                  <g transform="rotate(8.5 32 32)" fill="none" stroke="#000000" strokeLinecap="round">
                    <path d="M 15.47 25.41 A 58.8 58.8 0 0 1 48.53 25.41" strokeWidth="4.7" />
                    <path d="M 18.39 33.17 A 54.6 54.6 0 0 1 45.61 33.17" strokeWidth="3.9" />
                    <path d="M 21.25 40.16 A 50.4 50.4 0 0 1 42.75 40.16" strokeWidth="3.25" />
                  </g>
                </svg>
              </div>
              <div className="flex flex-col">
                <span className="text-sm sm:text-lg font-black tracking-tight text-white leading-tight">
                  kaito<span className="text-red-500 font-black">-music</span>
                </span>
              </div>
            </button>

            {/* Audio (音声) / MV (動画) Mode Switcher */}
            <div className="flex items-center bg-neutral-900/90 border border-neutral-700/80 rounded-full p-0.5 shadow-inner gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setPlayerMode('cover')}
                className={`px-2 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  playerMode === 'cover'
                    ? 'bg-neutral-800 text-white shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
                title="音声・カバーアートモード（通信量節約・BGM再生）"
              >
                <Music className="w-3.5 h-3.5" />
                <span className="hidden">音声</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlayerMode('video');
                  setVideoLayout('theater');
                  if (!currentTrack && queue.length > 0) {
                    playTrack(queue[0]);
                  }
                }}
                className={`px-2 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  playerMode === 'video'
                    ? 'bg-gradient-to-r from-red-600 to-rose-600 text-white shadow-md shadow-red-900/40 ring-1 ring-red-400'
                    : 'text-neutral-400 hover:text-red-400'
                }`}
                title={currentTrack ? 'ミュージックビデオ（MV）モードに切り替え' : 'MVモード（曲を選んでMVを大画面再生）'}
              >
                <Tv className="w-3.5 h-3.5 text-red-400" />
                <span>MV</span>
                {playerMode === 'video' && (
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
                )}
              </button>
            </div>
          </div>

          {/* Mobile Right Quick Actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('tools')}
              aria-label="ツール"
              title="ツール（動画・ゲーム・マンガ）"
              className={`px-2 py-1.5 rounded-full border text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer ${
                activeView === 'tools'
                  ? 'bg-red-600/20 border-red-500/50 text-red-300'
                  : 'bg-neutral-900/90 hover:bg-neutral-800 text-neutral-200 border-neutral-800'
              }`}
            >
              <Wrench className="w-3.5 h-3.5 text-red-400" />
              <span>ツール</span>
            </button>
            <button
              type="button"
              onClick={() => navigateTo('search')}
              aria-label="検索"
              className="p-2 rounded-full bg-neutral-900/90 hover:bg-neutral-800 text-neutral-200 border border-neutral-800 transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setNotificationDrawerOpen(true)}
              title="通知 & アクティビティ"
              className="relative p-2 bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 hover:text-white border border-neutral-800 rounded-lg transition-colors shrink-0 cursor-pointer"
            >
              <Bell className="w-4 h-4 text-neutral-300" />
              {unreadNotificationCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 py-0.2 rounded-full bg-red-600 text-white font-mono text-[10px] font-bold ring-2 ring-[#070708] animate-pulse">
                  {unreadNotificationCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
              title={currentUser ? `ログイン中: ${currentUser.username}${currentUser.email ? ` (${currentUser.email})` : ''}` : 'ゲスト利用中 (アカウント登録・ログイン)'}
              className={`p-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm shrink-0 cursor-pointer border ${
                currentUser
                  ? 'bg-neutral-900 hover:bg-neutral-800 text-white border-neutral-700/80'
                  : 'bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 border-neutral-800'
              }`}
            >
              {currentUser ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <User className="w-3.5 h-3.5 text-emerald-400" />
                </>
              ) : (
                <User className="w-3.5 h-3.5 text-neutral-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setDeviceMode('pc')}
              title="パソコン版表示に切り替え"
              className="px-2 py-2 bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 hover:text-white border border-neutral-800 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
            >
              <Monitor className="w-3.5 h-3.5 text-red-400" />
              <span>PC版</span>
            </button>
          </div>
        </div>

        {showPwaModal && (
          <IOSInstallGuideModal onClose={() => setShowPwaModal(false)} />
        )}
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-40 w-full bg-[#070708]/95 backdrop-blur-md border-b border-neutral-800/80">
      {/* Row 1: Brand + Centered Search Bar (never overflows) + Essential Actions */}
      <div className="max-w-[1440px] mx-auto px-4 md:px-6 lg:px-8 py-2.5 sm:py-0 sm:h-14 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-4">
        {/* Left: Brand & Audio/MV Toggle */}
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => navigateTo('home')}
            className="flex items-center gap-2 text-left group whitespace-nowrap shrink-0 focus:outline-none cursor-pointer"
          >
            <div className="w-8 h-8 rounded-full bg-black ring-1 ring-white/15 flex items-center justify-center shadow-lg shadow-red-600/30 group-hover:scale-105 transition-transform overflow-hidden">
              <svg viewBox="0 0 64 64" className="w-7 h-7" aria-hidden="true">
                <circle cx="32" cy="32" r="28" fill="#EF1D36" />
                <g transform="rotate(8.5 32 32)" fill="none" stroke="#000000" strokeLinecap="round">
                  <path d="M 15.47 25.41 A 58.8 58.8 0 0 1 48.53 25.41" strokeWidth="4.7" />
                  <path d="M 18.39 33.17 A 54.6 54.6 0 0 1 45.61 33.17" strokeWidth="3.9" />
                  <path d="M 21.25 40.16 A 50.4 50.4 0 0 1 42.75 40.16" strokeWidth="3.25" />
                </g>
              </svg>
            </div>
            <span className="text-base sm:text-lg font-black tracking-tight text-white leading-tight">
              kaito<span className="text-red-500 font-black">-music</span>
            </span>
          </button>

          {/* Audio (音声) / MV (動画) Mode Switcher */}
          <div className="flex items-center bg-neutral-900/90 border border-neutral-800 rounded-full p-0.5 gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setPlayerMode('cover')}
              className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                playerMode === 'cover'
                  ? 'bg-neutral-800 text-white shadow-sm'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
              title="音声・カバーアートモード（通信量節約・BGM再生）"
            >
              <Music className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">音声</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPlayerMode('video');
                setVideoLayout('theater');
                if (!currentTrack && queue.length > 0) {
                  playTrack(queue[0]);
                }
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                playerMode === 'video'
                  ? 'bg-gradient-to-r from-red-600 to-rose-600 text-white shadow-sm'
                  : 'text-neutral-400 hover:text-red-400'
              }`}
              title={currentTrack ? 'ミュージックビデオ（MV）モードに切り替え' : 'MVモード（曲を選んでMVを大画面再生）'}
            >
              <Tv className="w-3.5 h-3.5 text-red-400" />
              <span>MV</span>
            </button>
          </div>
        </div>

        {/* Center: Spacious Flexible Search Bar (drops to full-width row on ultra-narrow viewports, centered flex-1 on >=640px) */}
        <div
          ref={searchBoxRef}
          className="relative order-last sm:order-none w-full sm:w-auto sm:flex-1 min-w-0 max-w-xl"
        >
          <form onSubmit={handleSearchSubmit} className="relative w-full">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400 pointer-events-none" />
            <input
              type="text"
              value={localInput}
              onChange={(e) => {
                setLocalInput(e.target.value);
                setIsSuggestOpen(true);
              }}
              onFocus={() => setIsSuggestOpen(true)}
              placeholder="楽曲、アーティスト、アルバムを検索..."
              className="w-full bg-neutral-900/95 hover:bg-neutral-900 text-sm text-white placeholder-neutral-500 pl-10 pr-9 py-2 rounded-full border border-neutral-700/80 focus:outline-none focus:border-red-500/80 focus:ring-1 focus:ring-red-500/50 transition-colors"
            />
            {localInput && (
              <button
                type="button"
                onClick={() => {
                  setLocalInput('');
                  setSuggestions([]);
                }}
                aria-label="検索をクリア"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </form>

          {/* Autocomplete + Search Conversion popover */}
          {isSuggestOpen && (conversions.length > 0 || suggestions.length > 0) && (
            <div className="absolute left-0 right-0 top-full mt-1.5 bg-[#121216] border border-neutral-800 rounded-xl shadow-2xl py-1 z-50 max-h-[65vh] overflow-y-auto">
              {conversions.length > 0 && (
                <>
                  <div className="px-3.5 py-1 text-[11px] font-medium text-red-400 uppercase tracking-wider">
                    検索変換
                  </div>
                  {conversions.map((conv) => (
                    <button
                      key={`nav-conv-${conv.query}`}
                      type="button"
                      onClick={() => handleSelectSuggestion(conv.query)}
                      className="w-full text-left px-3.5 py-2 text-sm text-white hover:bg-neutral-800/80 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <ArrowRightLeft className="w-3.5 h-3.5 text-red-400 shrink-0" />
                        <span className="truncate font-semibold">{conv.label}</span>
                      </span>
                      <span className="text-[10px] font-bold text-neutral-400 shrink-0">変換</span>
                    </button>
                  ))}
                </>
              )}
              {suggestions.length > 0 && (
                <>
                  <div className="px-3.5 py-1 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">
                    検索候補
                  </div>
                  {suggestions
                    .filter((item) => !conversions.some((c) => c.query.toLowerCase() === item.toLowerCase()))
                    .map((item, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSelectSuggestion(item)}
                        className="w-full text-left px-3.5 py-2 text-sm text-neutral-200 hover:bg-neutral-800/70 hover:text-white flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                        <span className="truncate">{item}</span>
                      </button>
                    ))}
                </>
              )}
            </div>
          )}
        </div>

        {/* Right: Clean Compact Actions + Tools Menu Popover */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Quick Direct Actions on Wide Desktop (xl+) */}
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            title="YouTube / Spotify プレイリストURLを一括インポート"
            className="hidden xl:flex px-3 py-1.5 bg-neutral-900 hover:bg-neutral-800 text-neutral-200 hover:text-white border border-neutral-800 rounded-lg text-xs font-semibold items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5 text-red-400" />
            <span>URLインポート</span>
          </button>

          <button
            type="button"
            onClick={() => openFreemakeModal(currentTrack)}
            title="Freemake ダウンロード & 形式変換 (MP3/M4A/FLAC/WAV/MP4)"
            className="hidden xl:flex px-3 py-1.5 bg-neutral-900 hover:bg-neutral-800 text-neutral-200 hover:text-white border border-neutral-800 rounded-lg text-xs font-semibold items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" />
            <span>ダウンロード</span>
          </button>

          {/* Notification Bell */}
          <button
            type="button"
            onClick={() => setNotificationDrawerOpen(true)}
            title="通知 & アクティビティ"
            aria-label="通知"
            className="relative p-2 bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 hover:text-white border border-neutral-800 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <Bell className="w-4 h-4" />
            {unreadNotificationCount > 0 && (
              <span className="absolute -top-1 -right-1 px-1.5 py-0.2 rounded-full bg-red-600 text-white font-mono text-[10px] font-bold ring-2 ring-[#070708]">
                {unreadNotificationCount}
              </span>
            )}
          </button>

          {/* Organized Features & Settings Menu Popover */}
          <div className="relative shrink-0" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              title="各種機能・統計・設定メニュー"
              className={`px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors whitespace-nowrap cursor-pointer ${
                moreMenuOpen
                  ? 'bg-neutral-800 text-white border-neutral-700'
                  : 'bg-neutral-900/90 hover:bg-neutral-800 text-neutral-200 border-neutral-800'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 text-red-400" />
              <span className="hidden md:inline">メニュー</span>
              <ChevronDown className="w-3.5 h-3.5 text-neutral-400 hidden sm:inline" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-2 w-72 sm:w-80 max-w-[calc(100vw-24px)] max-h-[78vh] overflow-y-auto rounded-2xl bg-[#121216]/98 backdrop-blur-xl border border-white/10 shadow-2xl p-3 z-50 space-y-3 text-xs">
                {/* Real Live Stats Summary */}
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setAccountModalOpen(true);
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-neutral-900/90 hover:bg-neutral-800 border border-neutral-800 flex items-center justify-between gap-2 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2 text-neutral-300">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                    <span>オンライン <strong className="text-white font-mono tabular-nums">{onlineCount}人</strong></span>
                  </span>
                  <span className="text-[11px] text-neutral-400 font-mono tabular-nums">
                    {stats.totalAccessCount.toLocaleString()}アクセス · {stats.totalAccountsCount.toLocaleString()}名
                  </span>
                </button>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setImportModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Link2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    <span className="truncate">URLインポート</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      openFreemakeModal(currentTrack);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="truncate">Freemake DL</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setQuizModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">イントロクイズ</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setMatchModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-pink-400 shrink-0" />
                    <span className="truncate">好み診断</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setCollabModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Users className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">共同作成</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setWrappedModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <BarChart2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    <span className="truncate">Wrapped分析</span>
                  </button>

                  {!isInstalled && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handlePwaClick();
                      }}
                      className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                    >
                      <Smartphone className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      <span className="truncate">アプリ化</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setSettingsModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <Settings className="w-3.5 h-3.5 text-neutral-300 shrink-0" />
                    <span className="truncate">設定</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setTermsModalOpen(true);
                    }}
                    className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800/80 text-neutral-200 flex items-center gap-2 cursor-pointer text-left"
                  >
                    <FileText className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                    <span className="truncate">利用規約</span>
                  </button>

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setAdminModalOpen(true);
                      }}
                      className="px-2.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 flex items-center gap-2 cursor-pointer text-left font-bold"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="truncate">管理者</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Account Button */}
          <button
            type="button"
            onClick={() => setAccountModalOpen(true)}
            title={currentUser ? `ログイン中: ${currentUser.username}${currentUser.email ? ` (${currentUser.email})` : ''}` : 'ゲスト利用中 (アカウント登録・ログイン)'}
            className={`px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shrink-0 cursor-pointer border whitespace-nowrap ${
              currentUser
                ? 'bg-neutral-900 hover:bg-neutral-800 text-white border-neutral-700/80'
                : 'bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 border-neutral-800'
            }`}
          >
            {currentUser ? (
              <>
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <User className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="hidden lg:inline font-mono truncate max-w-[100px]">
                  {currentUser.username}
                </span>
              </>
            ) : (
              <>
                <User className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                <span className="hidden lg:inline">アカウント</span>
              </>
            )}
          </button>

          {/* Mobile / PC Edition Quick Switcher */}
          <button
            type="button"
            onClick={() => setDeviceMode('mobile')}
            title="スマホ版表示に切り替え"
            className="px-2.5 py-2 bg-neutral-900/90 hover:bg-neutral-800 text-neutral-300 hover:text-white border border-neutral-800 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5 text-red-400" />
            <span className="hidden md:inline">スマホ版</span>
          </button>
        </div>
      </div>

      {/* Row 2: Clean Horizontally Scrollable Navigation Bar (Zero Overflow, Clean Readability) */}
      <nav
        aria-label="メインナビゲーション"
        className="border-t border-white/[0.06] bg-[#070708]/80"
      >
        <div className="max-w-[1440px] mx-auto px-4 md:px-6 lg:px-8 flex items-center gap-1 sm:gap-1.5 py-1.5 overflow-x-auto scrollbar-none text-[13px] font-medium">
          <button
            type="button"
            onClick={() => navigateTo('home')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'home'
                ? 'bg-white/10 text-white font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            ホーム
          </button>
          <button
            type="button"
            onClick={() => {
              navigateTo('home');
              setTimeout(() => {
                const el = document.getElementById('oricon-ranking-section');
                el?.scrollIntoView({ behavior: 'smooth' });
              }, 80);
            }}
            className="px-3 py-1.5 rounded-lg text-neutral-300 hover:text-white hover:bg-white/[0.04] transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
            title="オリコン週間ランキングへスクロール"
          >
            <Crown className="w-3.5 h-3.5 text-red-500" />
            <span>オリコン</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (libraryTab === 'shared_offline') setLibraryTab('playlists');
              navigateTo('library');
            }}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'library' && libraryTab !== 'shared_offline'
                ? 'bg-white/10 text-white font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            ライブラリ
          </button>
          <button
            type="button"
            onClick={() => {
              setLibraryTab('shared_offline');
              navigateTo('library');
            }}
            title="誰でもアップロード・オフライン再生できる共有ライブラリを開く"
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer ${
              activeView === 'library' && libraryTab === 'shared_offline'
                ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                : 'text-neutral-400 hover:text-emerald-300 hover:bg-white/[0.04]'
            }`}
          >
            <Globe className="w-3.5 h-3.5 text-emerald-400" />
            <span>共有オフライン</span>
          </button>
          <button
            type="button"
            onClick={() => navigateTo('party')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              activeView === 'party'
                ? 'bg-red-500/15 text-red-300 font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Radio className="w-3.5 h-3.5 text-red-500" />
            <span>同時聴きラウンジ</span>
          </button>
          <button
            type="button"
            onClick={() => navigateTo('podcasts')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              activeView === 'podcasts'
                ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Podcast className="w-3.5 h-3.5 text-emerald-400" />
            <span>ポッドキャスト</span>
          </button>
          <button
            type="button"
            onClick={() => setAiPlaylistModalOpen(true)}
            className="px-3 py-1.5 rounded-lg text-neutral-300 hover:text-amber-200 hover:bg-white/[0.04] transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
            title="AIプレイリスト / AIラジオを生成"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            <span>AI選曲</span>
          </button>
          <button
            type="button"
            onClick={() => setDspModalOpen(true)}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              vocalLevel < 100 || spatialAudio !== 'off' || audioQuality === 'lossless' || audioQuality === 'hires'
                ? 'bg-sky-500/15 text-sky-300 font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
            title="ハイレゾ / 空間オーディオ / カラオケ(Sing) / DJクロスフェード"
          >
            <Sliders className="w-3.5 h-3.5 text-sky-400" />
            <span>DSP</span>
          </button>
          <button
            type="button"
            onClick={() => navigateTo('tools')}
            title="ツール（内蔵サイト13種・動画/ゲーム/マンガ）"
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              activeView === 'tools'
                ? 'bg-red-500/15 text-red-300 font-semibold'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Wrench className="w-3.5 h-3.5 text-red-400" />
            <span>ツール</span>
          </button>
        </div>
      </nav>

      {showPwaModal && (
        <IOSInstallGuideModal onClose={() => setShowPwaModal(false)} />
      )}
    </header>
  );
};
