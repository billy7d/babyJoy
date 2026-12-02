import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { CartProvider } from "../lib/cart";
import {
  CatalogProvider,
  type ApiProduct,
  type CatalogBootstrapPayload,
} from "../lib/catalog-context";
import { AccessRequiredPage } from "./access-required";

export function StorefrontRouteShell({
  children,
  gateVerified = false,
  initialBootstrap,
  initialProducts,
}: {
  children: React.ReactNode;
  gateVerified?: boolean;
  initialBootstrap?: CatalogBootstrapPayload | null;
  initialProducts?: ApiProduct[] | null;
}) {
  const { pathname } = useLocation();
  const [allowed, setAllowed] = useState(true);
  const skipInitialSessionCheck = useRef(gateVerified);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const response = await fetch("/api/storefront/session", {
          headers: { accept: "application/json" },
        });
        if (!cancelled && !response.ok) setAllowed(false);
      } catch {
        // The server-side route gate remains authoritative during a transient
        // client check failure.
      }
    };
    if (skipInitialSessionCheck.current) {
      skipInitialSessionCheck.current = false;
    } else {
      void check();
    }
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [pathname]);

  if (!allowed) return <AccessRequiredPage />;
  return (
    <CatalogProvider
      initialBootstrap={initialBootstrap}
      initialProducts={initialProducts}
    >
      <CartProvider>{children}</CartProvider>
    </CatalogProvider>
  );
}
