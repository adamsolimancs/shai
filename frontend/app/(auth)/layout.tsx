import type { Metadata } from "next";

export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <section className="panel mx-auto mt-6 w-full max-w-md space-y-6 p-6 sm:mt-12 sm:p-8">{children}</section>;
}
