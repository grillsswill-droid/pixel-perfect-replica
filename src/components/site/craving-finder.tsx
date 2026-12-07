import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Loader2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { recommendCravings } from '@/lib/cravings.functions';
import type { MenuItem } from '@/lib/menu-types';
import { formatMoney } from '@/lib/pricing';
import { foodImage } from '@/lib/food-images';

const prompts = ['Spicy chicken under $15', 'Vegetarian comfort food', 'Something sweet to share'];
export function CravingFinder({ onSelect }: { onSelect: (item: MenuItem) => void }) {
  const [craving, setCraving] = useState('');
  const [vegetarian, setVegetarian] = useState(false);
  const recommend = useServerFn(recommendCravings);
  const mutation = useMutation({ mutationFn: recommend });
  const valid = craving.trim().length >= 3;
  return <section className="craving-finder mb-6 border-b border-border py-5 sm:mb-8 sm:py-7" aria-labelledby="craving-title">
    <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-8">
      <form onSubmit={(event) => { event.preventDefault(); if (valid) mutation.mutate({ data: { craving, vegetarian } }); }}>
        <p className="mb-2 flex items-center gap-2 text-xs font-bold tracking-widest text-ember uppercase"><Sparkles className="h-4 w-4" /> Craving matcher</p>
        <h2 id="craving-title" className="font-display text-3xl leading-none font-black uppercase sm:text-4xl">What are you hungry for?</h2>
        <p className="mt-3 text-sm text-muted-foreground">Tell us your cravings, budget or dietary needs. We’ll suggest menu items to consider.</p>
        <label htmlFor="craving-request" className="sr-only">Describe your craving or dietary needs</label>
        <Textarea id="craving-request" value={craving} maxLength={600} disabled={mutation.isPending} onChange={(event) => setCraving(event.target.value)} placeholder="e.g. Crispy, spicy and filling, no mushrooms" aria-describedby="craving-help" className="mt-5 min-h-28 rounded-lg bg-card text-base" />
        <p id="craving-help" className="mt-2 text-xs text-muted-foreground">Always confirm allergens and ingredients with our team before ordering.</p>
        <div className="mt-3 flex flex-wrap gap-2">{prompts.map(prompt => <Button key={prompt} disabled={mutation.isPending} type="button" size="sm" variant="secondary" className="min-h-11 rounded-full" onClick={() => setCraving(prompt)}>{prompt}</Button>)}</div>
        <label className="mt-4 flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" checked={vegetarian} disabled={mutation.isPending} onChange={(event) => setVegetarian(event.target.checked)} className="h-5 w-5 accent-primary" /> Vegetarian-labelled items only</label>
        <Button type="submit" variant="hero" size="xl" disabled={!valid || mutation.isPending} className="mt-4 w-full sm:w-auto">{mutation.isPending ? <><Loader2 className="animate-spin" /> Finding matches</> : 'Find my match'}</Button>
      </form>
      <div aria-live="polite" aria-busy={mutation.isPending} className="min-h-40 py-4 sm:p-5">
        {mutation.data?.error ? <p role="alert" className="font-semibold text-destructive">{mutation.data.error}</p> : null}
        {mutation.error ? <p role="alert" className="font-semibold text-destructive">We couldn’t find your matches right now. Please try again.</p> : null}
        {!mutation.data && !mutation.error ? <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">Your matches will appear here, ready to add to your bag.</div> : null}
        {mutation.data && !mutation.data.error ? <div><h3 className="font-display text-xl font-black uppercase">Your best matches</h3>{mutation.data.picks.length ? <ul className="mt-4 space-y-3">{mutation.data.picks.map(({ item, reason }) => <li key={item.id}><Button type="button" variant="ghost" onClick={() => onSelect(item)} className="grid h-auto w-full grid-cols-[56px_minmax(0,1fr)_auto] gap-3 whitespace-normal rounded-lg border bg-card p-4 text-left hover:bg-card"><img src={foodImage(item.image_key, item.slug)} alt="" width="56" height="56" loading="lazy" className="h-14 w-14 rounded-md object-cover" /><span className="min-w-0"><span className="block font-display font-black uppercase">{item.name}</span><span className="mt-1 block text-sm text-muted-foreground">{reason}</span></span><span className="font-black">{formatMoney(item.price_cents)}</span></Button></li>)}</ul> : <p className="mt-3 text-sm">No confident matches yet. Try adding a flavour, budget or ingredient you’d like.</p>}{mutation.data.note ? <p className="mt-4 text-xs text-muted-foreground">{mutation.data.note}</p> : null}</div> : null}
      </div>
    </div>
  </section>;
}
