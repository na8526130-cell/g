import React, { useState } from 'react';
import { Maximize2, Minimize2, RotateCw } from 'lucide-react';
import kaitoTubeHtml from '../../assets/kaito-tube.html?raw';

export const KaitoTubeTool: React.FC = () => {
  const [reloadSeq, setReloadSeq] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-[70] bg-[#070708] flex flex-col p-2 sm:p-3'
          : 'flex flex-col rounded-2xl border border-neutral-800/90 bg-[#0d0d10] overflow-hidden'
      }
    >
      {/* Compact Frame Controls Bar */}
      <div className="px-3 py-2 bg-[#121216] border-b border-neutral-800/90 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-5 h-5 rounded-md bg-[#ff7b1c] text-[#111827] text-xs font-black flex items-center justify-center shrink-0">
            海
          </span>
          <span className="text-xs font-bold text-white truncate">海斗tube</span>
          <span className="hidden md:inline text-[11px] text-neutral-400 truncate">
            YouTube 検索・高画質/音声再生・チャンネル・プレイリスト対応
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setReloadSeq((n) => n + 1)}
            className="px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs font-medium text-neutral-200 flex items-center gap-1.5 cursor-pointer transition-colors"
            title="海斗tubeを再読み込み"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">再読込</span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            className="px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs font-medium text-neutral-200 flex items-center gap-1.5 cursor-pointer transition-colors"
            title={isFullscreen ? '全画面を終了' : '全画面表示'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-red-400" />
                <span>縮小</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">全画面</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Embedded Viewport */}
      <div
        style={{ WebkitOverflowScrolling: 'touch', touchAction: 'auto' }}
        className={
          isFullscreen
            ? 'flex-1 min-h-0 mt-2 rounded-xl overflow-hidden bg-[#0f141b]'
            : 'w-full h-[74vh] min-h-[520px] bg-[#0f141b]'
        }
      >
        <iframe
          key={`kaitotube-${reloadSeq}`}
          srcDoc={kaitoTubeHtml}
          title="海斗tube"
          loading="eager"
          style={{ touchAction: 'auto' }}
          className="w-full h-full border-0 bg-[#0f141b]"
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-read; clipboard-write"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock allow-modals"
        />
      </div>
    </div>
  );
};
