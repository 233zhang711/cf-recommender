#pragma once
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <list>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

typedef struct TimePos {
    int pos_ms;
    int pos_sec;
    int pos_min;
} TimePos_t;

typedef struct Event {
    int id;
    void (*cb)(void);
    void* arg;
    TimePos_t timePos;
    int64_t interval;
    int64_t nextTriggerMs;
} Event_t;

class TimeWheel {
    typedef std::shared_ptr<TimeWheel> TimeWheelPtr;
    typedef void (*EventCallback_t)(void);
    typedef std::vector<std::list<Event_t>> EventSlotList_t;

public:
    TimeWheel();
    ~TimeWheel();

    void initTimeWheel(int steps = 1000, int maxMin = 1440);
    void createTimingEvent(int interval, EventCallback_t callback, bool runImmediately = false);
    void stop();

private:
    void loop();
    int createEventId();
    void collectDueEvents(std::list<Event_t>& eventList, std::vector<EventCallback_t>& dueCallbacks);
    void getTriggerTimeFromInterval(int64_t intervalMs, TimePos_t& timePos) const;
    void insertEventToSlot(int64_t delayMs, Event_t& event);
    int64_t getCurrentMs(TimePos_t timePos) const;

    EventSlotList_t m_eventSlotList;
    TimePos_t m_timePos;
    std::thread m_loopThread;
    std::atomic<bool> m_running{false};
    std::condition_variable m_cv;

    int m_firstLevelCount;
    int m_secondLevelCount;
    int m_thirdLevelCount;

    int m_steps;
    int m_increaseId;
    int64_t m_elapsedMs;
    std::mutex m_mutex;
};
