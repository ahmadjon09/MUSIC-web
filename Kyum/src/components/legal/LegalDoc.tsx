export interface Section {
  heading: string;
  body: string[];
}

/** Plain, readable legal pages: no motion, no chrome, just the text. */
export function LegalDoc({ title, updated, sections }: { title: string; updated: string; sections: Section[] }) {
  return (
    <article className="page-enter mx-auto max-w-2xl px-4 pt-8 pb-16 sm:px-6">
      <h1 className="text-3xl font-black tracking-tight">{title}</h1>
      <p className="mt-1 text-xs text-ink-3">Oxirgi tahrir: {updated}</p>
      <div className="mt-7 flex flex-col gap-7">
        {sections.map((section) => (
          <section key={section.heading}>
            <h2 className="text-base font-black">{section.heading}</h2>
            {section.body.map((paragraph, index) => (
              <p key={index} className="mt-2 text-sm leading-relaxed text-ink-2">
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </div>
    </article>
  );
}
