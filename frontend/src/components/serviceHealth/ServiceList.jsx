import ServiceCard from "./ServiceCard";
import EmptyState from "./EmptyState";

export default function ServiceList({ services, range }) {
  if (!services || services.length === 0) {
    return (
      <EmptyState
        title="No Services Found"
        description="No service matches your search and filter."
      />
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5">
      {services.map((service) => (
        <ServiceCard
          key={service.id}
          service={service}
          range={range}
        />
      ))}
    </div>
  );
}