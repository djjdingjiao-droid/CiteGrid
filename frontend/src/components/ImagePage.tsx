import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { BBox } from "../types";

interface Props {
  src: string;
  rect: BBox;
  root: HTMLElement | null;
  immediate: boolean;
}

function Tile({ src, rect, root, immediate }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, show] = useState(immediate);
  const [failed, fail] = useState(false);
  const zh = useI18n().lang === "zh";
  useEffect(() => {
    const el = ref.current;
    if (!root || !el) return;
    const io = new IntersectionObserver(([entry]) => show(entry.isIntersecting), {
      root,
      rootMargin: "650px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  const [l, t, r, b] = rect;
  return (
    <div
      ref={ref}
      className="image-tile"
      style={{
        left: l * 100 + "%",
        top: t * 100 + "%",
        width: (r - l) * 100 + "%",
        height: (b - t) * 100 + "%",
      }}
    >
      {visible &&
        (failed ? (
          <button className="btn btn-sm" onClick={() => fail(false)}>
            {zh ? "重新加载图片" : "Reload image"}
          </button>
        ) : (
          <img src={src} alt="" decoding="async" draggable={false} onError={() => fail(true)} />
        ))}
    </div>
  );
}

export interface ImageSource {
  docId: string;
  page: number;
  tiles: BBox[];
  url?: string;
}
export function ImagePage({ image, root }: { image: ImageSource; root: HTMLElement | null }) {
  return (
    <>
      {image.tiles.map((box, i) => (
        <Tile
          key={image.docId + "-" + image.page + "-" + i}
          rect={box}
          root={root}
          immediate={image.page === 1 && i === 0}
          src={
            image.url ??
            "/api/v2/documents/" +
              encodeURIComponent(image.docId) +
              "/pages/" +
              image.page +
              "/preview?tile=" +
              i
          }
        />
      ))}
    </>
  );
}
