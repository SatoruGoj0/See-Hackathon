import { createFileRoute, Link } from "@tanstack/react-router";
import { Logo } from "@/components/see/Logo";
import { Wordmark } from "@/components/see/Wordmark";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "SEE | Find your Space" },
      { name: "description", content: "SEE replaces endless profile browsing with curated micro-groups of 4–6 people, matched for friendship or collaboration." },
      { property: "og:title", content: "SEE | Find your Space" },
      { property: "og:description", content: "Curated micro-groups of 4–6 people for friendship and collaboration." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

/** Soft shapes in the logo's teal, shaped like its rounded letters. */
function Shapes() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="blob absolute -bottom-28 -right-24 h-96 w-96 rotate-12 bg-brand/20" />
      <div className="blob-alt absolute -bottom-10 right-48 h-40 w-44 -rotate-6 bg-terracotta/25" />
      <div className="blob-alt absolute bottom-40 -right-8 h-28 w-32 bg-brand/35" />
    </div>
  );
}

function Landing() {
  return (
    <div className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <Wordmark withTagline />
        <nav className="flex items-center gap-2">
          <a href="#how" className="hidden min-h-11 items-center px-3 text-sm font-medium text-muted-foreground hover:text-foreground sm:inline-flex">How it works</a>
          <a href="#modes" className="hidden min-h-11 items-center px-3 text-sm font-medium text-muted-foreground hover:text-foreground sm:inline-flex">Friendship & Collaboration</a>
          <Link to="/auth" className="inline-flex min-h-11 items-center px-3 text-sm font-semibold text-foreground">Log in</Link>
        </nav>
      </header>

      <section className="relative">
        <Shapes />
        <div className="relative mx-auto grid max-w-6xl gap-12 px-6 pb-24 pt-12 md:grid-cols-[1.1fr_1fr] md:pt-20">
          <div>
            <h1 className="text-5xl font-semibold leading-[1.05] text-foreground md:text-7xl">Find your Space.</h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted-foreground">
              Get matched into a micro-group of 4–6 people for friendship or collaboration.
            </p>
            <div className="mt-10 flex flex-col gap-3 sm:flex-row">
              <Link to="/auth" className="inline-flex h-14 items-center justify-center gap-2 rounded-full bg-primary px-8 text-base font-semibold text-primary-foreground shadow-soft transition-transform duration-200 hover:-translate-y-0.5">
                Create account
              </Link>
              <a href="#how" className="inline-flex h-14 items-center justify-center rounded-full border border-border px-8 text-base font-semibold text-foreground hover:bg-card">
                See how it works
              </a>
            </div>
            <p className="mt-4 text-sm text-muted-foreground">Takes about a minute</p>
          </div>

          <div className="relative">
            <div aria-hidden="true" className="blob absolute -inset-x-6 -inset-y-8 rotate-3 bg-brand/15" />
            <div className="relative rounded-3xl border border-border bg-card p-6 shadow-soft">
              <div className="flex items-center justify-between">
                <p className="font-display text-2xl font-semibold">Weekend Wanderers</p>
                <span className="rounded-full bg-friend-tint px-3 py-1 text-xs font-semibold text-friend">Friendship</span>
              </div>
              <div className="mt-5 flex -space-x-2">
                {["NB", "LK", "ML", "You"].map((n, i) => (
                  <span key={n} className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-card text-xs font-semibold" style={{ background: `oklch(0.86 0.06 ${210 + i * 12})`, color: `oklch(0.3 0.08 ${210 + i * 12})` }}>{n}</span>
                ))}
              </div>
              <div className="mt-6 space-y-3">
                <div className="rounded-2xl bg-tint p-4 text-sm"><span className="font-semibold">SEE Guide</span> · Which place in your city do you wish more people knew about?</div>
                <div className="rounded-2xl bg-muted p-4 text-sm">The tiny bookshop behind Rustaveli. Saturday walk?</div>
              </div>
            </div>
            <div className="absolute -bottom-8 -left-6 hidden w-60 rounded-3xl border border-border bg-card p-4 shadow-soft md:block">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-collab-tint px-3 py-1 text-xs font-semibold text-collab">Collaboration</span>
              </div>
              <p className="mt-3 text-sm font-medium">Build Club is looking for a designer for the December hackathon.</p>
            </div>
          </div>
        </div>
      </section>

      <section id="how" className="border-t border-border bg-card/60">
        <div className="mx-auto max-w-6xl px-6 py-24">
          <h2 className="text-4xl font-semibold md:text-5xl">Small groups instead of endless profile browsing</h2>
          <div className="mt-14 grid gap-6 md:grid-cols-3">
            {[
              { title: "Tell us what you're after", body: "Share your interests, values, goals and the skills you bring. It takes about a minute." },
              { title: "Get matched into a Space", body: "Our compatibility algorithm puts you in a micro-group of 4–6 people who fit and complement you." },
              { title: "Talk, play, then meet", body: "SEE Guide keeps the conversation going with topics, encouragement and games until you meet in person." },
            ].map((s) => (
              <div key={s.title} className="rounded-3xl border border-border bg-background p-7">
                <h3 className="text-xl font-semibold">{s.title}</h3>
                <p className="mt-2 leading-relaxed text-muted-foreground">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="modes" className="mx-auto max-w-6xl px-6 py-24">
        <h2 className="text-4xl font-semibold md:text-5xl">Two ways to connect.</h2>
        <p className="mt-4 max-w-xl text-lg text-muted-foreground">Pick one or both. Each has its own feed and its own Spaces.</p>
        <div className="mt-12 grid gap-6 md:grid-cols-2">
          <div className="rounded-3xl bg-friend-tint p-8">
            <h3 className="text-3xl font-semibold text-friend">Friendship</h3>
            <p className="mt-3 text-foreground/80">Find people to explore the city with, share hobbies and build a circle that actually shows up.</p>
            <div className="mt-6 flex flex-wrap gap-2">
              {["Coffee walks", "Games night", "Language exchange", "Photo trips"].map((t) => (
                <span key={t} className="rounded-full bg-card px-3 py-1.5 text-sm font-medium text-friend">{t}</span>
              ))}
            </div>
          </div>
          <div className="rounded-3xl bg-collab-tint p-8">
            <h3 className="text-3xl font-semibold text-collab">Collaboration</h3>
            <p className="mt-3 text-foreground/80">Meet makers with complementary skills to start projects and join hackathons.</p>
            <div className="mt-6 flex flex-wrap gap-2">
              {["Side projects", "Hackathons", "Skill swaps", "Co-founders"].map((t) => (
                <span key={t} className="rounded-full bg-card px-3 py-1.5 text-sm font-medium text-collab">{t}</span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="border-y border-border bg-card/60">
        <div className="mx-auto grid max-w-6xl gap-10 px-6 py-24 md:grid-cols-2">
          <div>
            <h2 className="text-4xl font-semibold">Meet SEE Guide.</h2>
            <p className="mt-4 text-lg leading-relaxed text-muted-foreground">
              SEE Guide posts conversation topics, nudges the group toward a first meetup and runs quick games like Two Truths and a Lie.
            </p>
          </div>
          <div>
            <h2 className="text-4xl font-semibold">Made for campus life.</h2>
            <p className="mt-4 text-lg leading-relaxed text-muted-foreground">
              Tell us if you study and where, and add your university to your profile.
            </p>
          </div>
        </div>
      </section>

      <section className="relative overflow-hidden">
        <Shapes />
        <div className="relative mx-auto max-w-6xl px-6 py-28 text-center">
          <h2 className="text-5xl font-semibold md:text-6xl">Find your Space.</h2>
          <Link to="/auth" className="mt-10 inline-flex h-14 items-center justify-center gap-2 rounded-full bg-primary px-10 text-base font-semibold text-primary-foreground shadow-soft">
            Create account
          </Link>
        </div>
      </section>

      <footer className="mx-auto flex max-w-6xl items-center justify-between px-6 py-8 text-sm text-muted-foreground">
        <Logo className="h-6 text-brand" />
        <span>Social Exchange Experience</span>
      </footer>
    </div>
  );
}
