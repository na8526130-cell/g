import React, { useEffect, useMemo } from 'react';
import { ArrowRight, Monitor, Music2, Radio, Smartphone, Users } from 'lucide-react';
import { DeviceMode, usePlayer } from '../context/PlayerContext';
import { api } from '../services/api';

export const DeviceModeSelector: React.FC = () => {
  const {
    setDeviceMode,
    currentTrack,
    listeningStats,
    followedArtists,
    likedTracks,
    recentTracks,
  } = usePlayer();

  useEffect(() => {
    const topArtists: string[] = [];
    const pushArtist = (name?: string) => {
      const clean = name?.trim();
      if (!clean) return;
      if (!topArtists.some((a) => a.toLowerCase() === clean.toLowerCase())) {
        topArtists.push(clean);
      }
    };
    listeningStats.topArtists.forEach((a) => pushArtist(a.artist));
    followedArtists.forEach((a) => pushArtist(a.name));
    likedTracks.forEach((t) => pushArtist(t.artist));
    recentTracks.forEach((t) => pushArtist(t.artist));

    api.prefetchBootData({ currentTrack, topArtists });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const recommendedMode = useMemo<DeviceMode>(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return 'mobile';
    }
    return 'pc';
  }, []);

  const handleSelect = (mode: DeviceMode) => {
    setDeviceMode(mode);
  };

  return (
    <main className="min-h-screen bg-[#070708] text-white selection:bg-red-600 selection:text-white">
      <header className="absolute inset-x-0 top-0 z-20">
        <nav aria-label="メインナビゲーション" className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
          <a href="#top" className="flex items-center gap-2.5" aria-label="Kaito Music ホーム">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#EF1D36]">
              <svg viewBox="0 0 64 64" className="h-7 w-7" aria-hidden="true">
                <g transform="rotate(8.5 32 32)" fill="none" stroke="#000000" strokeLinecap="round">
                  <path d="M 15.47 25.41 A 58.8 58.8 0 0 1 48.53 25.41" strokeWidth="4.7" />
                  <path d="M 18.39 33.17 A 54.6 54.6 0 0 1 45.61 33.17" strokeWidth="3.9" />
                  <path d="M 21.25 40.16 A 50.4 50.4 0 0 1 42.75 40.16" strokeWidth="3.25" />
                </g>
              </svg>
            </span>
            <span className="text-lg font-black tracking-tight">kaito<span className="text-red-500">-music</span></span>
          </a>
          <div className="flex items-center gap-5 text-sm font-medium text-neutral-300">
            <a href="#features" className="hidden transition-colors hover:text-white sm:inline">できること</a>
            <a href="#start" className="rounded-full border border-white/20 px-4 py-2 text-white transition-colors hover:border-red-500 hover:bg-red-600">聴きはじめる</a>
          </div>
        </nav>
      </header>

      <section id="top" className="relative isolate flex min-h-[680px] items-center overflow-hidden sm:min-h-[740px]">
        <img
          src="/assets/images/hero_ytmusic_curated_1793266769181.jpg"
          alt="レコードプレーヤーとヘッドホンが並ぶ音楽スタジオ"
          className="absolute inset-0 -z-20 h-full w-full object-cover object-center"
        />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black via-black/80 to-black/15" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-[#070708] via-transparent to-black/30" />

        <div className="mx-auto w-full max-w-7xl px-5 pb-16 pt-32 sm:px-8 sm:pb-24">
          <div className="max-w-2xl">
            <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/30 px-3.5 py-2 text-xs font-semibold tracking-wide text-neutral-200 backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              音楽を、もっと自分らしく
            </p>
            <h1 className="text-balance text-4xl font-black leading-[1.12] tracking-tight sm:text-6xl lg:text-7xl">
              好きな音楽に、<br />
              <span className="text-red-500">ひとつ先の楽しみ</span>を。
            </h1>
            <p className="mt-6 max-w-xl text-pretty text-base leading-relaxed text-neutral-200 sm:text-lg">
              聴く。映像を観る。歌詞を追う。<br className="hidden sm:block" />
              Kaito Musicは、あなたの「好き」をひとつの場所で楽しめる音楽プレーヤーです。
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => handleSelect(recommendedMode)}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-red-600 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-red-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
              >
                おすすめの画面で聴きはじめる
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <a href="#features" className="inline-flex min-h-12 items-center justify-center rounded-full border border-white/25 bg-black/20 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10">
                Kaito Musicを知る
              </a>
            </div>
            <p className="mt-4 text-xs text-neutral-400">スマートフォン・パソコンに合わせて表示を選べます</p>
          </div>
        </div>
        <a href="#features" aria-label="Kaito Musicの機能を見る" className="absolute bottom-7 left-1/2 hidden -translate-x-1/2 text-xs tracking-[0.2em] text-neutral-400 sm:block">
          SCROLL TO EXPLORE
        </a>
      </section>

      <section id="features" className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-28">
        <div className="max-w-2xl">
          <p className="text-xs font-bold tracking-[0.22em] text-red-500">YOUR MUSIC, YOUR WAY</p>
          <h2 className="mt-4 text-balance text-3xl font-bold tracking-tight sm:text-4xl">聴くだけじゃない。<br className="sm:hidden" />音楽の時間を、まるごと楽しもう。</h2>
          <p className="mt-5 text-pretty leading-relaxed text-neutral-400">
            その日の気分に合う曲を探すところから、誰かと一緒に楽しむ時間まで。再生のまわりにある体験も、ひとつにつなげました。
          </p>
        </div>

        <div className="mt-12 grid gap-4 md:grid-cols-3">
          <article className="flex min-h-64 flex-col justify-between border-t border-neutral-700 py-6 sm:px-3">
            <div>
              <Music2 className="h-6 w-6 text-red-500" aria-hidden="true" />
              <h3 className="mt-6 text-xl font-bold">聴く。観る。</h3>
              <p className="mt-3 text-sm leading-relaxed text-neutral-400">音声モードでBGMのように。MVモードで映像と一緒に。気分に合わせた再生スタイルを選べます。</p>
            </div>
            <p className="mt-8 text-xs font-semibold tracking-wide text-neutral-500">AUDIO / MUSIC VIDEO</p>
          </article>
          <article className="flex min-h-64 flex-col justify-between border-t border-neutral-700 py-6 sm:px-3">
            <div>
              <Radio className="h-6 w-6 text-red-500" aria-hidden="true" />
              <h3 className="mt-6 text-xl font-bold">歌詞と音に、没入する。</h3>
              <p className="mt-3 text-sm leading-relaxed text-neutral-400">歌詞を見ながら聴いたり、イコライザーで音の印象を調整したり。お気に入りの一曲を、もっと自分好みに。</p>
            </div>
            <p className="mt-8 text-xs font-semibold tracking-wide text-neutral-500">LYRICS / SOUND</p>
          </article>
          <article className="flex min-h-64 flex-col justify-between border-t border-neutral-700 py-6 sm:px-3">
            <Users className="h-6 w-6 text-red-500" aria-hidden="true" />
            <div>
              <h3 className="mt-6 text-xl font-bold">好きな曲を、誰かと。</h3>
              <p className="mt-3 text-sm leading-relaxed text-neutral-400">リスニングパーティーやプレイリスト共有で、離れていても同じ音楽を楽しむきっかけに。</p>
            </div>
            <p className="mt-8 text-xs font-semibold tracking-wide text-neutral-500">LISTENING PARTY / SHARE</p>
          </article>
        </div>
      </section>

      <section id="start" className="border-t border-neutral-800 bg-[#0c0c0e]">
        <div className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24">
          <div className="flex flex-col gap-10 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-xl">
              <p className="text-xs font-bold tracking-[0.22em] text-red-500">READY WHEN YOU ARE</p>
              <h2 className="mt-4 text-balance text-3xl font-bold tracking-tight sm:text-4xl">いつもの端末から、<br />音楽をはじめよう。</h2>
              <p className="mt-4 leading-relaxed text-neutral-400">使う端末に合わせて表示モードを選べます。起動後も、設定からいつでも切り替えられます。</p>
            </div>
            <div className="grid w-full gap-3 sm:grid-cols-2 lg:max-w-xl">
              <button
                type="button"
                onClick={() => handleSelect('mobile')}
                className={`group flex min-h-24 items-center justify-between rounded-xl border p-5 text-left transition-colors hover:border-red-500/70 hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400 ${recommendedMode === 'mobile' ? 'border-red-500/50' : 'border-neutral-700'}`}
              >
                <span><span className="block text-base font-bold">スマートフォン</span><span className="mt-1 block text-xs text-neutral-400">片手で使いやすいコンパクト表示</span></span>
                <Smartphone className="h-5 w-5 shrink-0 text-red-500" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => handleSelect('pc')}
                className={`group flex min-h-24 items-center justify-between rounded-xl border p-5 text-left transition-colors hover:border-red-500/70 hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400 ${recommendedMode === 'pc' ? 'border-red-500/50' : 'border-neutral-700'}`}
              >
                <span><span className="block text-base font-bold">パソコン</span><span className="mt-1 block text-xs text-neutral-400">検索や再生操作を見渡せる表示</span></span>
                <Monitor className="h-5 w-5 shrink-0 text-red-500" aria-hidden="true" />
              </button>
            </div>
          </div>
          <footer className="mt-16 flex flex-col gap-3 border-t border-neutral-800 pt-6 text-xs text-neutral-500 sm:flex-row sm:items-center sm:justify-between">
            <span className="font-semibold tracking-wide text-neutral-400">kaito-music</span>
            <span>音楽の楽しみ方を、もっと自由に。</span>
          </footer>
        </div>
      </section>
    </main>
  );
};
