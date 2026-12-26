# Documentatie-index

Aanvullende documentatie bij ScoreScan. De productintroductie en installatie
staan in de [README](../README.md); het contract voor AI-codingagenten staat in
[AGENTS.md](../AGENTS.md). Werken er meerdere agents tegelijk in deze
repository? Volg dan de sectie 'Parallel work' in [AGENTS.md](../AGENTS.md).

## Handleidingen en controles

- [Handleiding (HANDLEIDING)](handleiding.md) —_bedienen van de app_
- [Frisse-installatiechecklist](fresh-install-checklist.md) —_stapsgewijze productie-installatie_
- [Feature-testdekking](feature-test-coverage.md) —_welke gedragingen de tests dekken (`test/features/`)_
- [Repository-inventaris](repository-inventory.md) —_welke bestanden (niet) in Git horen_
- [Docker-secretscontrole](docker-secrets-review.md) —_hoe secrets via Compose lopen_
- [UX-ontwerpnotities](ux-design-notes.md) —_ontwerpkeuzes van de interface_

## Beslissingsrecords

- [2026-11-20 security-remediation](decisions/20261120230715-security-remediation/plan.md) —_plan, voortgang en samenvatting van de security-upgrade_
- [2026-12-25 agent-ready-hardening](decisions/20261225-agent-ready-hardening/plan.md) — _plan voor veilig parallel werken met agents en de beveiligingsmaatregelen_

Schemawijzigingen voor bestaande databases gaan in
`scripts/schema-upgrades/` (zie AGENTS.md); dit is geen migratieservice.
