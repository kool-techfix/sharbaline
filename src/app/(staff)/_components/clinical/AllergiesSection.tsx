import { StatusChip } from "@/components/StatusChip";
import { t } from "@/lib/i18n";
import { formatHospitalDate } from "@/lib/time";
import type { AllergyList } from "@/server/services/clinical/allergies";
import { ChangeAllergy } from "./ChangeAllergy";
import { RecordAllergy, RecordNoKnownAllergies } from "./RecordAllergy";

/**
 * The patient's current allergies with the controls to add one, record "no known allergies" or
 * change a status (D-007). Nurses and doctors both use it; the services check the role.
 */
export function AllergiesSection({ patientId, allergies }: { patientId: string; allergies: AllergyList }) {
  const hasActiveAllergy = allergies.allergies.some((allergy) => allergy.status === "active");
  return (
    <section aria-labelledby="allergies-title" className="space-y-4 rounded-md border border-border bg-surface p-5">
      <h2 id="allergies-title" className="text-2xl font-bold">
        {t("clinical.allergies.title")}
      </h2>
      {allergies.allergies.length === 0 ? (
        <p className="text-muted">
          {allergies.noKnownAllergies ? t("clinical.allergies.noneKnown") : t("clinical.allergies.notRecordedHint")}
        </p>
      ) : (
        <ul className="space-y-3">
          {allergies.allergies.map((allergy) => (
            <li key={allergy.id} className="space-y-2 rounded-md border border-border p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-lg font-bold">{allergy.allergen}</span>
                <StatusChip tone={allergy.status === "active" ? "danger" : "neutral"}>
                  {t(`clinical.allergies.status.${allergy.status}`)}
                </StatusChip>
                {allergy.severity ? (
                  <span>
                    {t("clinical.allergies.severity")}: {t(`clinical.allergies.severity.${allergy.severity}`)}
                  </span>
                ) : null}
              </div>
              <p>
                <span className="text-muted">{t("clinical.allergies.reaction")}: </span>
                {allergy.reaction ?? t("patients.none")}
              </p>
              <p className="text-sm text-muted">
                {t("clinical.allergies.recordedOn", { date: formatHospitalDate(allergy.recordedAt) })}
              </p>
              <ChangeAllergy patientId={patientId} allergyId={allergy.id} allergen={allergy.allergen} status={allergy.status} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <RecordAllergy patientId={patientId} />
        {!hasActiveAllergy && !allergies.noKnownAllergies ? <RecordNoKnownAllergies patientId={patientId} /> : null}
      </div>
    </section>
  );
}
