const logoUrl = `${import.meta.env.BASE_URL}CCDSB100.jpg`;

export function ProjectIdentity() {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <img src={logoUrl} width={44} height={44} alt=""
        className="size-11 shrink-0 rounded-md border border-border bg-white object-contain" />
      <div className="min-w-0">
        <p className="text-base font-semibold leading-tight">CCD-SB100</p>
        <p className="mt-0.5 text-sm text-muted-foreground">Monitoramento de infraestrutura</p>
      </div>
    </div>
  );
}
