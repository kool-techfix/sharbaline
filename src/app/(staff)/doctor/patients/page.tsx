import { t } from "@/lib/i18n";
import { requireRole } from "@/server/http/guard";
import { PatientSearch } from "../../_components/patients/PatientSearch";
import { search } from "../actions";

export const dynamic = "force-dynamic";

/** Doctors find patients who aren't in today's queue, the same audited search as the nurse. */
export default async function DoctorPatientsPage() {
  await requireRole("doctor");
  return (
    <section aria-labelledby="patients-title" className="space-y-6">
      <div>
        <h1 id="patients-title" className="text-3xl font-bold">
          {t("patients.search.title")}
        </h1>
        <p className="mt-2 max-w-3xl text-muted">{t("doctor.patients.intro")}</p>
      </div>
      <PatientSearch search={search} recordPath="/doctor/patients" />
    </section>
  );
}
