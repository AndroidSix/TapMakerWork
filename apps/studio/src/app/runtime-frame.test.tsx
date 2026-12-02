// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useRuntimeFrameUrls } from "./runtime-frame";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function FramePair({ editor, live }: { editor: Blob; live: Blob }) {
  const [editorUrl, liveUrl] = useRuntimeFrameUrls(editor, live);
  return <><img src={editorUrl || undefined} /><img src={liveUrl || undefined} /></>;
}

it("shares a frame between panes and releases it only after the last pane replaces it", async () => {
  const first = new Blob(["first"]);
  const second = new Blob(["second"]);
  const createUrl = vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revokeUrl = vi.spyOn(URL, "revokeObjectURL");
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<FramePair editor={first} live={first} />));
    expect(createUrl).toHaveBeenCalledTimes(1);

    await act(async () => root.render(<FramePair editor={first} live={second} />));
    expect(createUrl).toHaveBeenCalledTimes(2);
    expect(revokeUrl).not.toHaveBeenCalled();

    await act(async () => root.render(<FramePair editor={second} live={second} />));
    expect(createUrl).toHaveBeenCalledTimes(2);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:first");
  } finally {
    await act(async () => root.unmount());
    expect(revokeUrl).toHaveBeenLastCalledWith("blob:second");
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  }
});
