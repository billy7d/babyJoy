import { lazy, Suspense, type ComponentProps } from "react";
import type { ProductDescriptionEditor as ProductDescriptionEditorType } from "./product-description-editor";

const LazyProductDescriptionEditor = lazy(() =>
  import("./product-description-editor").then((mod) => ({
    default: mod.ProductDescriptionEditor,
  })),
);

export function ProductDescriptionEditor(
  props: ComponentProps<typeof ProductDescriptionEditorType>,
) {
  return (
    <Suspense
      fallback={
        <div className="rich-editor-shell" aria-busy="true">
          <p className="rich-editor-status">Đang tải trình soạn thảo nội dung…</p>
        </div>
      }
    >
      <LazyProductDescriptionEditor {...props} />
    </Suspense>
  );
}
