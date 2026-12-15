import { ApiError } from '@/lib/api';
import { useState, type FormEvent } from 'react';
import { Redirect, useSearch } from 'wouter';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProjectIdentity } from '@/components/project-identity';
import { useAuth } from '@/lib/auth';

export default function Login() {
  const { user, offlineDemo, openOfflineDemo, signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const search = useSearch();
  if (user || offlineDemo) {
    return <Redirect replace to={search ? `/?${search}` : "/"} />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();

    if (!trimmedEmail || !password) {
      setError('Informe o e-mail e a senha.');
      event.currentTarget.querySelector<HTMLInputElement>(trimmedEmail ? '#password' : '#email')?.focus();
      return;
    }

    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      await signIn(trimmedEmail, password);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setError('E-mail ou senha inválidos.');
      } else {
        setError('Não foi possível conectar ao painel. Verifique a conexão e tente novamente.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="border-t-4 border-t-primary border-b border-b-border bg-card">
        <div className="mx-auto max-w-6xl px-5 py-4 sm:px-8">
          <ProjectIdentity />
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-5xl flex-1 items-center gap-8 px-5 py-10 sm:px-8 lg:grid-cols-[1fr_26rem] lg:gap-16 lg:py-16">
        <section aria-labelledby="login-heading" className="w-full max-w-md rounded-lg border border-border bg-card p-5 sm:p-8 lg:col-start-2 lg:row-start-1">
          <h1 id="login-heading" className="text-2xl font-semibold tracking-tight">Entrar no painel</h1>

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <div>
              <label htmlFor="email" className="mb-1.5 block text-sm font-medium">E-mail</label>
              <Input
                id="email"
                name="email"
                spellCheck={false}
                type="email"
                autoComplete="username"
                value={email}
                onChange={event => {
                  setEmail(event.target.value);
                  if (error) setError('');
                }}
                aria-describedby={error ? 'login-error' : undefined}
                className="h-11 bg-card"
              />
            </div>

            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium">Senha</label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={event => {
                    setPassword(event.target.value);
                    if (error) setError('');
                  }}
                  aria-describedby={error ? 'login-error' : undefined}
                  className="h-11 bg-card pr-12"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(value => !value)}
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  className="absolute inset-y-1 right-1 grid w-9 place-items-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {showPassword ? <EyeOff aria-hidden="true" size={16} /> : <Eye aria-hidden="true" size={16} />}
                </button>
              </div>
            </div>

            {error && (
              <p id="login-error" role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}

            <Button type="submit" disabled={submitting} className="h-11 w-full">
              {submitting ? (
                <><Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> Entrando…</>
              ) : 'Entrar'}
            </Button>

            <Button type="button" variant="outline" disabled={submitting} className="h-11 w-full"
              onClick={openOfflineDemo}>
              Abrir demonstração
            </Button>
          </form>
        </section>
        <section aria-labelledby="project-heading" className="max-w-lg border-t border-border pt-5 lg:col-start-1 lg:row-start-1 lg:border-t-0 lg:pt-0">
          <h2 id="project-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Projeto CCD-SB100
          </h2>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground sm:text-base">
            Painel de infraestrutura da pesquisa em inteligência artificial aplicada à agricultura, com apoio da FAPESP e Fundação Shunji Nishimura de Tecnologia.
          </p>
        </section>
      </main>
    </div>
  );
}
