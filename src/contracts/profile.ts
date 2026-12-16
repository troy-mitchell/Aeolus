// Private resources for one project launch. Keep MCP values out of Run and Spec.
export interface WorkProfile {
  cwd: string;
  root: string;
  instructions?: string;
  skills?: string;
  mcp?: string;
}
