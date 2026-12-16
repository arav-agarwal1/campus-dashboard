type ProfileField = { key: string; label: string; type?: "email" | "tel" | "boolean" | "date" | "month" | "year"; required?: boolean };

export const PROFILE_GROUPS: { title: string; fields: ProfileField[] }[] = [
  { title: "Contact", fields: [
    { key: "firstName", label: "First name", required: true },
    { key: "lastName", label: "Last name", required: true },
    { key: "preferredName", label: "Preferred name" },
    { key: "pronouns", label: "Pronouns" },
    { key: "email", label: "Application email", type: "email", required: true },
    { key: "phone", label: "Phone", type: "tel", required: true },
    { key: "address.line1", label: "Street address" },
    { key: "address.city", label: "City" },
    { key: "address.state", label: "State or region" },
    { key: "address.zip", label: "ZIP or postal code" },
    { key: "address.country", label: "Country" },
  ] },
  { title: "Education", fields: [
    { key: "education.school", label: "School" },
    { key: "education.degree", label: "Degree" },
    { key: "education.major", label: "Major" },
    { key: "education.minor", label: "Minor" },
    { key: "education.gpa", label: "GPA" },
    { key: "education.startMonthYear", label: "Start month and year" },
    { key: "education.gradMonth", label: "Graduation month", type: "month" },
    { key: "education.gradYear", label: "Graduation year", type: "year" },
  ] },
  { title: "Eligibility and availability", fields: [
    { key: "coOpAvailableFrom", label: "Earliest co-op start", type: "date" },
    { key: "workAuthorizedUS", label: "Authorized to work in the U.S.", type: "boolean", required: true },
    { key: "needsSponsorship", label: "Needs sponsorship now or in the future", type: "boolean", required: true },
    { key: "over18", label: "At least 18 years old", type: "boolean", required: true },
    { key: "willingToRelocate", label: "Willing to relocate", type: "boolean", required: true },
  ] },
  { title: "Experience and links", fields: [
    { key: "currentEmployer", label: "Current employer" },
    { key: "currentTitle", label: "Current title" },
    { key: "links.linkedin", label: "LinkedIn" },
    { key: "links.github", label: "GitHub" },
    { key: "links.website", label: "Portfolio" },
    { key: "howDidYouHear", label: "Default referral source" },
  ] },
  { title: "Optional self-identification", fields: [
    { key: "eeo.gender", label: "Gender" },
    { key: "eeo.race", label: "Race" },
    { key: "eeo.hispanic", label: "Hispanic or Latino" },
    { key: "eeo.veteran", label: "Veteran status" },
    { key: "eeo.disability", label: "Disability status" },
  ] },
];

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type ProfileValues = Record<string, string | boolean>;
export type EditableProfile = { values: ProfileValues; revision: string | null; emailOverride: boolean };
