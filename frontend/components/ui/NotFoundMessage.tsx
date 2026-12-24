import Link from "@/components/ui/Link";

type NotFoundMessageProps = { title: string; children: string; links: { href: string; label: string }[] };

export default function NotFoundMessage({ title, children, links }: NotFoundMessageProps) {
  return (
    <div className="max-w-prose py-8 sm:py-14">
      <h1 className="text-3xl font-extrabold">{title}</h1>
      <p className="mt-3 text-muted">{children}</p>
      <p className="mt-6 flex flex-wrap gap-3">
        {links.map((link, index) => (
          <Link key={link.href} href={link.href} className={index ? "button" : "button button-primary"}>
            {link.label}
          </Link>
        ))}
      </p>
    </div>
  );
}
