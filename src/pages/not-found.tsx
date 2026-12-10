import { Link } from 'wouter';
import { ArrowLeft } from 'lucide-react';

const logoUrl = `${import.meta.env.BASE_URL}CCDSB100.jpg`;

export default function NotFound() {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-8 text-center shadow-[0_4px_20px_rgba(33,64,45,.035)]">
        <div className="mx-auto h-14 w-14 overflow-hidden rounded-xl bg-card ring-1 ring-border">
          <img
            src={logoUrl}
            alt="Logo do Projeto CCD-SB100"
            className="h-full w-full object-cover"
          />
        </div>
        <div className="mt-5 font-mono text-[10px] font-medium uppercase tracking-[.16em] text-muted-foreground">
          Erro 404
        </div>
        <h1 className="mt-2 font-display text-[26px] font-extrabold tracking-[-.045em] text-foreground">
          Página não encontrada
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          O endereço acessado não existe neste dashboard.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex min-h-9 items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar ao dashboard
        </Link>
      </div>
    </main>
  );
}
