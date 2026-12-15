import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Bucket } from '@/lib/api';
import { ALL_SERVICES, serviceSection } from './dashboardScope';
import { bucketNames, periodNames } from './metricPresentation';
import type { Environment, Period } from './mock-data';

type Props = {
  area: string;
  realMode: boolean;
  collectionScope?: React.ReactNode;
  period: Period;
  customPeriod?: React.ReactNode;
  customPeriodActive?: boolean;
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
  customPeriod,
  customPeriodActive,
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
  const compact = area === 'overview';
  const showSearch = area !== 'qdrant' && !compact;
  return (
    <div className={compact ? 'px-2 py-2 sm:px-3' : 'flex flex-col gap-2 px-2 py-2 md:flex-row md:items-center md:justify-between md:gap-3 md:px-7 md:py-3'}>
      <p className={compact ? 'sr-only' : 'text-sm font-semibold'}>Filtros</p>
      <div className={compact ? 'flex min-w-0 flex-wrap items-center gap-1.5 max-[359px]:gap-1 sm:gap-2' : 'grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center'}>
        {/* Period Selector including 1h */}
        {area !== 'qdrant' && <div className="col-span-2 inline-flex h-10 items-center rounded-md border border-input bg-muted/60 p-1" role="group" aria-label="Período" data-testid="filter-period">
          {(['1h', '24h', '7d', '30d'] as Period[]).map((item) => (
            <button
              key={item}
              type="button"
              aria-label={periodNames[item]}
              aria-pressed={!customPeriodActive && period === item}
              onClick={() => setPeriod(item)}
              data-testid={`button-period-${item}`}
              className={`h-8 rounded text-sm font-medium motion-safe:transition-colors ${compact ? 'px-1.5 max-[359px]:px-1 sm:px-3' : 'px-3'} ${
                !customPeriodActive && period === item ? 'bg-card text-primary ring-1 ring-inset ring-input' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {item.replace(/(h|d)$/, ' $1')}
            </button>
          ))}
        </div>}
        {area !== 'qdrant' && (compact ? customPeriod : <div className="col-span-2 grid">{customPeriod}</div>)}

        {/* Dynamic Bucket Selector */}
        {area !== 'qdrant' && !compact && setBucket && (
          <Select value={bucket} onValueChange={(val: Bucket) => setBucket(val)}>
            <SelectTrigger aria-label="Agrupar por intervalo" data-testid="select-bucket" className="h-10 w-full border-input bg-card text-sm sm:w-52">
              <span className="text-muted-foreground">Agrupar:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(bucketNames).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* Environment Selector */}
        <Select value={environment} onValueChange={(value: Environment) => setEnvironment(value)}>
          <SelectTrigger aria-label="Ambiente" data-testid="select-environment" className={compact
            ? 'h-10 min-w-24 flex-1 gap-1 overflow-hidden border-input bg-card px-2 text-sm sm:w-auto sm:max-w-48 sm:flex-initial'
            : 'h-10 w-full border-input bg-card text-sm sm:w-[145px]'}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="Produção">Produção</SelectItem>
            <SelectItem value="Homologação">Homologação</SelectItem>
            <SelectItem value="Desenvolvimento">Desenvolvimento</SelectItem>
          </SelectContent>
        </Select>

        {/* Service Selector */}
        {showSearch && area !== 'sla' && <Select value={service} onValueChange={setService}>
          <SelectTrigger aria-label="Serviço" data-testid="select-service" className="h-10 w-full border-input bg-card text-sm sm:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SERVICES}>{ALL_SERVICES}</SelectItem>
            {Object.entries(serviceSection).filter(([name, section]) => section === area && (!realMode || !['Memorystore', 'Pub/Sub'].includes(name))).map(([name]) => (
              <SelectItem key={name} value={name}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>}
        {collectionScope && <div className="col-span-2">{collectionScope}</div>}

        {/* Search */}
        {showSearch && <div className="relative col-span-2 w-full sm:w-[240px]">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={realMode ? 'Buscar métricas ou recursos' : 'Buscar recursos de demonstração'}
            placeholder={realMode ? 'Buscar métricas ou recursos…' : 'Buscar recursos…'}
            data-testid="input-resource-search"
            className="h-10 border-input bg-card pl-9 pr-9 text-sm placeholder:text-muted-foreground"
          />
          {search && (
            <button type="button" aria-label="Limpar busca" onClick={event => {
              setSearch('');
              event.currentTarget.parentElement?.querySelector('input')?.focus();
            }} className="absolute right-0 top-0 grid h-10 w-9 place-items-center rounded-md text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>}
        {showSearch && service !== ALL_SERVICES && (
          <button type="button" className="col-span-2 min-h-9 rounded-md px-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
            onClick={() => { setSearch(''); setService(ALL_SERVICES); }}>
            Limpar serviço e busca
          </button>
        )}
      </div>
    </div>
  );
}
