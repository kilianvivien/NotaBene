import { BookOpenCheck, GraduationCap, Wand2, type LucideIcon } from 'lucide-react';
import type { AgentSkillId } from '@/lib/ai/agentSkills';

/** One icon per agent skill, shared by its card, its setup and its run. */
export const SKILL_ICONS: Record<AgentSkillId, LucideIcon> = {
  afterLecture: BookOpenCheck,
  prepareExam: GraduationCap,
  tidyCourse: Wand2,
};
