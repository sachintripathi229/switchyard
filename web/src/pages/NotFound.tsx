import { Link } from "react-router-dom";
import { Button, Empty } from "../components/ui";

export function NotFound() {
  return (
    <div className="card" style={{ marginTop: 40 }}>
      <Empty title="This track doesn't go anywhere" action={<Link to="/"><Button variant="primary">Back to overview</Button></Link>}>
        The page you're looking for doesn't exist.
      </Empty>
    </div>
  );
}
