import { useLayoutEffect, useRef, useState } from "react";

export type CaptureRuntime = (opts?: {
  projectName?: string;
  projectTitle?: string;
  sourceId?: string;
  orientation?: "portrait" | "landscape";
  viewportWidth?: number;
  viewportHeight?: number;
  allowPermissionPrompt?: boolean;
  knownFrameId?: string;
}) => Promise<{
  ok: boolean;
  frameId?: string;
  png?: Uint8Array<ArrayBuffer>;
  sourceId?: string;
  sourceName?: string;
  width?: number;
  height?: number;
  permission?: string;
  error?: string;
  candidates?: Array<{ id: string; name: string }>;
}>;

export function useRuntimeFrameUrls(editorFrame?: Blob, liveFrame?: Blob): [string, string] {
  const cache = useRef(new Map<Blob, string>());
  const [urls, setUrls] = useState<[string, string]>(["", ""]);

  useLayoutEffect(() => {
    const frames = cache.current;
    return () => {
      for (const url of frames.values()) URL.revokeObjectURL(url);
      frames.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const frames = cache.current;
    for (const [blob, url] of frames) {
      if (blob !== editorFrame && blob !== liveFrame) {
        URL.revokeObjectURL(url);
        frames.delete(blob);
      }
    }

    const getUrl = (blob?: Blob) => {
      if (!blob) return "";
      const cached = frames.get(blob);
      if (cached) return cached;
      const url = URL.createObjectURL(blob);
      frames.set(blob, url);
      return url;
    };
    const editorUrl = getUrl(editorFrame);
    const liveUrl = getUrl(liveFrame);
    setUrls((previous) => previous[0] === editorUrl && previous[1] === liveUrl ? previous : [editorUrl, liveUrl]);
  }, [editorFrame, liveFrame]);

  return urls;
}
