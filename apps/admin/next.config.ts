import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Stops `next dev` writing an AGENTS.md here: CLAUDE.md is the only agent instruction file.
  agentRules: false,
};

export default nextConfig;
