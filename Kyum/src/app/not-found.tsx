import Link from "next/link";

export const metadata = { robots: { index: false, follow: true } };

export default function NotFound() {
  return (
    <div className="page-enter grid min-h-[50vh] place-items-center px-4 text-center">
      <div>
        <p className="text-6xl font-black tracking-tight text-accent">404</p>
        <h1 className="mt-2 text-xl font-black">Sahifa topilmadi</h1>
        <p className="mt-1 text-sm text-ink-3">Havola eski bo&apos;lishi yoki noto&apos;g&apos;ri yozilgan bo&apos;lishi mumkin.</p>
        <Link
          href="/"
          className="mt-5 inline-flex rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110"
        >
          Bosh sahifaga
        </Link>
      </div>
    </div>
  );
}
