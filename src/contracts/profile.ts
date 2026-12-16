// Private resources for one project launch. Keep MCP values out of Run and Spec.
export interface WorkProfile {
  cwd: string;
  root: string;
  instructions?: string;
  instructionsFile?: string;
  skills?: string;
  mcp?: string;
}
