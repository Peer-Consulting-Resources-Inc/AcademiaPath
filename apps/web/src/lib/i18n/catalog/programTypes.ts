/** AP-PROG-01: program types (certification or academic), their badges, and the certificates page of academic courses. */
const en = {
  label: 'Program type',
  save: 'Save type',
  types: { academic: 'Academic', certification: 'Certification' },
  hint: 'Only courses of certification programs issue certificates. Certificates already issued always stay valid.',
  badgeLabel: 'Program type',
  saved: (name: string, type: string) => `${name} is now a ${type.toLowerCase()} program.`,
  noCertificatesTitle: "This course doesn't issue certificates",
  noCertificatesBody: 'It belongs to an academic program: only courses of certification programs issue certificates. Certificates already issued stay valid.',
};

type ProgramTypeMessages = typeof en;

const es: ProgramTypeMessages = {
  label: 'Tipo de programa',
  save: 'Guardar tipo',
  types: { academic: 'Académico', certification: 'Certificación' },
  hint: 'Solo los cursos de programas de certificación emiten certificados. Los certificados ya emitidos siguen siendo válidos.',
  badgeLabel: 'Tipo de programa',
  saved: (name, type) => `${name} ahora es un programa de tipo ${type.toLowerCase()}.`,
  noCertificatesTitle: 'Este curso no emite certificados',
  noCertificatesBody: 'Pertenece a un programa académico: solo los cursos de programas de certificación emiten certificados. Los certificados ya emitidos siguen siendo válidos.',
};

export const programTypes = { en, es };
