import type { CSSProperties, ReactNode } from "react";
export const colors = {
  bg: "#17121d",
  surface: "#241b2d",
  border: "#51435f",
  ink: "#fff8ed",
  muted: "#bdb1c7",
  gold: "#ffca7b",
  mint: "#39d58a",
} as const;
export const input: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  font: "inherit",
  background: colors.bg,
  color: colors.ink,
  border: "1px solid " + colors.border,
  borderRadius: 9,
  padding: "12px 13px",
  marginTop: 7,
  marginBottom: 15,
};
export const button: CSSProperties = {
  padding: "11px 15px",
  background: colors.gold,
  color: colors.bg,
  border: 0,
  borderRadius: 9,
  cursor: "pointer",
  fontWeight: 800,
};
export const subtle: CSSProperties = {
  ...button,
  background: "#392b47",
  color: colors.ink,
  border: "1px solid " + colors.border,
};
export function Shell({
  brand,
  kicker,
  title,
  description,
  children,
}: {
  brand: string;
  kicker: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        minHeight: "100vh",
        background: colors.bg,
        color: colors.ink,
        fontFamily: "Lato,system-ui,sans-serif",
      }}
    >
      <header
        style={{
          padding: 24,
          borderBottom: "1px solid " + colors.border,
          display: "flex",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <strong style={{ fontSize: 26 }}>{brand}</strong>
        <small style={{ color: colors.muted }}>PRIVATE DEMO · NOT PRODUCTION</small>
      </header>
      <main style={{ maxWidth: 1100, margin: "38px auto", padding: "0 22px" }}>
        <small style={{ color: colors.gold, fontWeight: 900, letterSpacing: 2 }}>{kicker}</small>
        <h1 style={{ fontSize: "clamp(34px,5vw,56px)", margin: "12px 0" }}>{title}</h1>
        <p style={{ color: colors.muted, lineHeight: 1.6 }}>{description}</p>
        {children}
      </main>
    </div>
  );
}
export function Panel({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section
      style={{
        background: colors.surface,
        border: "1px solid " + colors.border,
        borderRadius: 16,
        padding: 20,
        flex: "1 1 360px",
        minWidth: 0,
      }}
    >
      <h2 style={{ marginTop: 0 }}>{heading}</h2>
      {children}
    </section>
  );
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: "block", fontSize: 13, color: colors.muted, marginTop: 12 }}>
      {label}
      {children}
    </label>
  );
}
export function Status({ message }: { message: string }) {
  return (
    <p role="status" style={{ minHeight: 20, color: colors.mint }}>
      {message}
    </p>
  );
}
