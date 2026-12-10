import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Bucket } from '@/lib/api';
import { ALL_SERVICES, serviceSection } from './dashboardScope';
import type { Environment, Period } from './mock-data';

type Props = {
  area: string;
  realMode: boolean;
  collectionScope?: React.ReactNode;
  period: Period;
  setPeriod: (value: Period) => void;
  bucket?: Bucket;
  setBucket?: (value: Bucket) => void;
  environment: Environment;
  setEnvironment: (value: Environment) => void;
  service: string;
  setService: (value: string) => void;
  search: string;
  setSearch: (value: string) => void;
};

export function FiltersBar({
  area,
  realMode,
  collectionScope,
  period,
  setPeriod,
  bucket = 'auto',
  setBucket,
  environment,
  setEnvironment,
  service,
  setService,
  search,
  setSearch,
}: Props) {
  const showSearch = area !== 'qdrant';
  return (
    <div className="flex flex-col gap-3 border-y border-border bg-background px-4 py-3 md:flex-row md:items-center md:justify-between md:px-7">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[.13em] text-muted-foreground">
        <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
        <span>Filtros</span>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {/* Period Selector including 1h */}
        {area !== 'qdrant' && <div className="inline-flex h-9 items-center rounded-md border border-border bg-card p-1" role="group" aria-label="Período" data-testid="filter-period">
          {(['1h', '24h', '7d', '30d'] as Period[]).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={period === item}
              onClick={() => setPeriod(item)}
              data-testid={`button-period-${item}`}
              className={`h-7 rounded px-3 text-xs font-semibold transition-colors ${
                period === item ? 'bg-accent text-primary' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {item}
            </button>
          ))}
        </div>}

        {/* Dynamic Bucket Selector */}
        {area !== 'qdrant' && setBucket && (
          <Select value={bucket} onValueChange={(val: Bucket) => setBucket(val)}>
            <SelectTrigger aria-label="Intervalo de agregação" data-testid="select-bucket" className="h-9 w-full border-border bg-card text-xs sm:w-[130px]">
              <span className="text-muted-foreground mr-1">Intervalo:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Auto</SelectItem>
              <SelectItem value="1m">1m</SelectItem>
              <SelectItem value="5m">5m</SelectItem>
              <SelectItem value="15m">15m</SelectItem>
              <SelectItem value="1h">1h</SelectItem>
              <SelectItem value="6h">6h</SelectItem>
            </SelectContent>
          </Select>
        )}

        {/* Environment Selector */}
        <Select value={environment} onValueChange={(value: Environment) => setEnvironment(value)}>
          <SelectTrigger aria-label="Ambiente" data-testid="select-environment" className="h-9 w-full border-border bg-card text-xs sm:w-[145px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="Produção">Produção</SelectItem>
            <SelectItem value="Homologação">Homologação</SelectItem>
            <SelectItem value="Desenvolvimento">Desenvolvimento</SelectItem>
          </SelectContent>
        </Select>

        {/* Service Selector */}
        {area !== 'qdrant' && area !== 'sla' && <Select value={service} onValueChange={setService}>
          <SelectTrigger aria-label="Serviço" data-testid="select-service" className="h-9 w-full border-border bg-card text-xs sm:w-[152px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SERVICES}>{ALL_SERVICES}</SelectItem>
            {Object.entries(serviceSection).filter(([name, section]) => section === area && (!realMode || !['Memorystore', 'Pub/Sub'].includes(name))).map(([name]) => (
              <SelectItem key={name} value={name}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>}
        {collectionScope}

        {/* Search */}
        {showSearch && <div className="relative w-full sm:w-[240px]">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={realMode ? 'Buscar métricas ou recursos' : 'Buscar recursos de demonstração'}
            placeholder={realMode ? 'Buscar métricas ou recursos…' : 'Buscar recursos de demonstração…'}
            data-testid="input-resource-search"
            className="h-9 border-border bg-card pl-9 pr-9 text-xs placeholder:text-muted-foreground"
          />
          {search && (
            <button type="button" aria-label="Limpar busca" onClick={event => {
              setSearch('');
              event.currentTarget.parentElement?.querySelector('input')?.focus();
            }} className="absolute right-0 top-0 grid h-9 w-9 place-items-center rounded-md text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>}
        {showSearch && service !== ALL_SERVICES && (
          <button type="button" className="min-h-9 rounded-md px-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
            onClick={() => { setSearch(''); setService(ALL_SERVICES); }}>
            Limpar serviço e busca
          </button>
        )}
      </div>
    </div>
  );
}
