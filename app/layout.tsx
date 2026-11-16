import * as React from "react";
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily: "Lato,Arial,sans-serif",
          background: "#17121D",
          color: "#FFF8ED",
        }}
      >
        {children}
      </body>
    </html>
  );
}
